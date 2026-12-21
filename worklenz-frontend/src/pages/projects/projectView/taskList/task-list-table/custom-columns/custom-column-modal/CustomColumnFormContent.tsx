import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Divider,
  Flex,
  Form,
  Input,
  message,
  Modal,
  Select,
  Tooltip,
  Typography,
  Popconfirm,
  theme,
  DeleteOutlined,
  EyeInvisibleOutlined,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_custom_field_create } from '@/shared/worklenz-analytics-events';
import SelectionTypeColumn from './selection-type-column/selection-type-column';
import { DependentSelectionTypeColumn } from './dependent-selection-type-column/dependent-selection-type-column';
import { NewParentFieldEditor } from './dependent-selection-type-column/new-parent-field-editor';
import NumberTypeColumn from './number-type-column/number-type-column';
import LabelTypeColumn from './label-type-column/label-type-column';
import FormulaTypeColumn from './formula-type-column/formula-type-column';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import {
  CustomFieldNumberTypes,
  CustomFieldsTypes,
  setCustomColumnModalAttributes,
  setCustomFieldType,
  setCustomFieldNumberType,
  setDecimals,
  setLabel,
  setLabelPosition,
  setExpression,
  setFirstNumericColumn,
  setSecondNumericColumn,
  setSelectionsList,
  setParentColumnId,
  setNewParentField,
  NEW_PARENT_COLUMN_ID,
  setLabelsList,
  resetCustomFieldValues,
  toApiCustomFieldType,
  toUiCustomFieldType,
} from '@features/projects/singleProject/task-list-custom-columns/task-list-custom-columns-slice';
import { selectCustomColumns } from '@/features/task-management/task-management.selectors';
import { ITaskCustomColumn } from '@/types/tasks/task.types';
import { getEligibleParentColumns } from '@/utils/cascading-selection';
import { getCustomColumnTypeDependentNames } from '@/utils/custom-column-type-dependencies';
import { getTaskCustomFieldDisplayName } from '@/utils/task-custom-columns';
import CustomColumnHeader from '../custom-column-header/custom-column-header';
import { nanoid } from '@reduxjs/toolkit';
import {
  CustomTableColumnsType,
  deleteCustomColumn as deleteCustomColumnFromColumns,
} from '@features/projects/singleProject/taskListColumns/taskColumnsSlice';
import KeyTypeColumn from './key-type-column/key-type-column';
import logger from '@/utils/errorLogger';
import {
  fetchTasksV3,
  fetchTaskListColumns,
  addCustomColumn,
  deleteCustomColumn as deleteCustomColumnFromTaskManagement,
  toggleColumnVisibility as toggleColumnVisibilityV2,
} from '@/features/task-management/task-management.slice';
import { tasksCustomColumnsService } from '@/api/tasks/tasks-custom-columns.service';
import { ExclamationCircleFilled } from '@/shared/antd-imports';
import { toggleColumnVisibility, updateCustomColumnPinned } from '@/features/tasks/tasks.slice';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { useCustomColumnVisibility } from '@/hooks/useCustomColumnVisibility';

interface CustomColumnFormContentProps {
  projectId?: string;
  onDone: () => void;
}

/**
 * The add/edit custom-column form, extracted from CustomColumnModal so it can
 * be rendered inline (no popup Modal) — e.g. inside the project settings modal's
 * Custom Columns section. `onDone` is called after a successful save/delete/cancel
 * so the caller can switch back to a list view.
 */
const CustomColumnFormContent = ({ projectId, onDone }: CustomColumnFormContentProps) => {
  const [mainForm] = Form.useForm();
  const { t } = useTranslation('task-list-table');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { socket } = useSocket();
  const { token } = theme.useToken();

  const dispatch = useAppDispatch();

  const {
    customColumnId,
    customColumnModalType,
    currentColumnData,
    canChangeColumnType,
    decimals,
    label,
    labelPosition,
    previewValue,
    expression,
    firstNumericColumn,
    secondNumericColumn,
    labelsList,
    selectionsList,
    parentColumnId,
    newParentField,
    customFieldType,
  } = useAppSelector(state => state.taskListCustomColumnsReducer);
  const projectCustomColumns = useAppSelector(selectCustomColumns) as ITaskCustomColumn[];
  const taskEntities = useAppSelector(state => state.taskManagement.entities);

  const fieldType: CustomFieldsTypes = useAppSelector(
    state => state.taskListCustomColumnsReducer.customFieldType
  );
  const numberType: CustomFieldNumberTypes = useAppSelector(
    state => state.taskListCustomColumnsReducer.customFieldNumberType
  );

  const openedColumn = currentColumnData;
  const isEditMode = customColumnModalType === 'edit';
  const editingColumnUuid: string | null = isEditMode
    ? customColumnId || openedColumn?.uuid || null
    : null;
  const dependentColumnNames = useMemo(
    () => getCustomColumnTypeDependentNames(
      projectCustomColumns || [], editingColumnUuid, openedColumn?.key
    ),
    [projectCustomColumns, editingColumnUuid, openedColumn?.key]
  );
  const hasDependentColumns = dependentColumnNames.length > 0;
  const isTypeChangeApplicable = !hasDependentColumns;
  const isTypeChangeAllowed = !isEditMode || (canChangeColumnType && isTypeChangeApplicable);
  const originalStoredFieldType =
    (openedColumn?.custom_column_obj?.fieldType as string | undefined) ||
    openedColumn?.field_type ||
    toApiCustomFieldType(customFieldType);
  const originalParentColumnId =
    originalStoredFieldType === 'selection'
      ? openedColumn?.custom_column_obj?.parentColumnId || null
      : null;
  const originalFieldType: CustomFieldsTypes = toUiCustomFieldType(
    originalStoredFieldType,
    originalParentColumnId
  );
  const previousTypeValueRef = useRef<string>(originalFieldType);
  const { isHidden, toggleVisibility } = useCustomColumnVisibility();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const eligibleParentColumns = useMemo(
    () => getEligibleParentColumns(projectCustomColumns || [], editingColumnUuid),
    [projectCustomColumns, editingColumnUuid]
  );
  const selectedParentColumn = useMemo((): ITaskCustomColumn | null => {
    if (!parentColumnId || parentColumnId === NEW_PARENT_COLUMN_ID) return null;
    return (projectCustomColumns || []).find(column => column.id === parentColumnId) || null;
  }, [projectCustomColumns, parentColumnId]);
  const isCreatingNewParent =
    customFieldType === 'dependent_selection' && parentColumnId === NEW_PARENT_COLUMN_ID;
  const isDependentSelectionUi = customFieldType === 'dependent_selection';
  const draftParentColumn = useMemo((): ITaskCustomColumn | null => {
    if (!isCreatingNewParent || !newParentField) return null;
    return {
      id: NEW_PARENT_COLUMN_ID,
      key: NEW_PARENT_COLUMN_ID,
      name: newParentField.name || t('customColumns.dependentSelection.newParentTitle', {
        defaultValue: 'New parent column',
      }),
      custom_column_obj: {
        fieldType: 'selection',
        selectionsList: newParentField.selections,
      },
    };
  }, [isCreatingNewParent, newParentField, t]);
  const parentColumnForEditor = selectedParentColumn || draftParentColumn;

  // In edit mode, stash the opened column's options while drafting a new parent so Cancel /
  // switching away can restore them without touching the opened column.
  const stashedSelectionsRef = useRef<typeof selectionsList | null>(null);
  // Field title of the opened column, restored if the user stops creating a new parent.
  const stashedFieldTitleRef = useRef<string | null>(null);

  /**
   * True when the opened column is a fresh Text column that holds no task values (for example a
   * column just added with the task list "+" button and named inline). Nothing can be lost by
   * turning it into the child column, so it keeps its name as the Field title.
   */
  const isOpenedColumnEmptyText = (): boolean => {
    if (!isEditMode || !editingColumnUuid || !openedColumn) return false;
    if (originalStoredFieldType !== 'text') return false;
    const entities = Object.values(taskEntities || {}) as Array<{
      custom_column_values?: Record<string, unknown>;
    }>;
    return !entities.some(task => {
      const taskValue = task.custom_column_values?.[openedColumn.key as string];
      return taskValue !== undefined && taskValue !== null && taskValue !== '';
    });
  };

  // Hidden child column whose children were loaded into the form; it is removed on save once the
  // opened column takes those children over (a parent's children belong to ONE child column).
  const pendingChildColumnRef = useRef<{ columnId: string; parentId: string } | null>(null);

  const getParentOptionIds = (parentId: string): Set<string> => {
    const parent = (projectCustomColumns || []).find(column => column.id === parentId);
    return new Set(
      (parent?.custom_column_obj?.selectionsList || []).map(option => option.selection_id)
    );
  };

  /**
   * Finds a not-yet-claimed child column of the parent: a hidden Selection column that holds the
   * child options saved with "Create new parent field" and has no task values.
   */
  const findUnclaimedChildColumn = (parentId: string): ITaskCustomColumn | null => {
    const parentOptionIds = getParentOptionIds(parentId);
    if (parentOptionIds.size === 0) return null;
    const entities = Object.values(taskEntities || {}) as Array<{
      custom_column_values?: Record<string, unknown>;
    }>;
    return (
      (projectCustomColumns || []).find(column => {
        if (!column.id || column.id === editingColumnUuid) return false;
        if (column.pinned !== false) return false;
        const columnObj = column.custom_column_obj;
        if (columnObj?.fieldType !== 'selection' || columnObj?.parentColumnId !== parentId) {
          return false;
        }
        const hasChildren = (columnObj.selectionsList || []).some(
          option => option.parent_selection_id && parentOptionIds.has(option.parent_selection_id)
        );
        if (!hasChildren) return false;
        const hasTaskValues = entities.some(task => {
          const taskValue = task.custom_column_values?.[column.key as string];
          return taskValue !== undefined && taskValue !== null && taskValue !== '';
        });
        return !hasTaskValues;
      }) || null
    );
  };

  /**
   * A parent's child options can be used by ONE child column. Picking a parent loads its parent
   * options; if its children are still unclaimed (saved hidden with the parent) the first column
   * takes them over, otherwise the child options start empty so new ones can be created under
   * each parent option. Children of the previously chosen parent are dropped.
   */
  const loadChildrenForParent = (nextParentColumnId: string) => {
    if (parentColumnId === nextParentColumnId) return;

    let baseSelections = selectionsList;
    if (parentColumnId && parentColumnId !== NEW_PARENT_COLUMN_ID) {
      const previousParentOptionIds = getParentOptionIds(parentColumnId);
      if (previousParentOptionIds.size > 0) {
        baseSelections = selectionsList.filter(
          selection =>
            !selection.parent_selection_id ||
            !previousParentOptionIds.has(selection.parent_selection_id)
        );
      }
    }

    pendingChildColumnRef.current = null;
    const unclaimed = findUnclaimedChildColumn(nextParentColumnId);
    if (unclaimed) {
      const inherited = (unclaimed.custom_column_obj?.selectionsList || []).map(option => ({
        ...option,
        selection_id: nanoid(),
      }));
      // Re-link copied children to the same parent option ids (parent ids are unchanged).
      baseSelections = [...baseSelections, ...inherited];
      pendingChildColumnRef.current = { columnId: unclaimed.id as string, parentId: nextParentColumnId };
    }

    if (baseSelections !== selectionsList) {
      dispatch(setSelectionsList(baseSelections));
    }
  };

  /** Removes the hidden child column whose children were taken over by the saved column. */
  const consumeUnclaimedChildColumn = async (finalParentId: string | null) => {
    const pending = pendingChildColumnRef.current;
    pendingChildColumnRef.current = null;
    if (!pending || pending.parentId !== finalParentId) return;
    try {
      await tasksCustomColumnsService.deleteCustomColumn(pending.columnId);
    } catch (error) {
      logger.error('Error removing taken-over child column:', error);
    }
  };

  const selectParentColumn = (nextParentColumnId: string | null) => {
    const isNextNew = nextParentColumnId === NEW_PARENT_COLUMN_ID;
    if (isNextNew && !newParentField) {
      dispatch(
        setNewParentField({
          name: '',
          // Start empty like dependent option groups: add via the
          // comma-separated input (no unused "press Enter" row).
          selections: [],
        })
      );
    }
    if (isEditMode) {
      if (isNextNew && parentColumnId !== NEW_PARENT_COLUMN_ID) {
        stashedSelectionsRef.current = selectionsList;
        dispatch(setSelectionsList([]));
        // A fresh empty Text column becomes the child and keeps its name. Any other opened column
        // is left untouched, so the new child column needs its own title.
        if (!isOpenedColumnEmptyText()) {
          stashedFieldTitleRef.current = mainForm.getFieldValue('fieldTitle') ?? null;
          mainForm.setFieldValue('fieldTitle', '');
        }
      } else if (!isNextNew && parentColumnId === NEW_PARENT_COLUMN_ID) {
        dispatch(setSelectionsList(stashedSelectionsRef.current || []));
        stashedSelectionsRef.current = null;
        dispatch(setNewParentField(null));
        if (stashedFieldTitleRef.current !== null) {
          mainForm.setFieldValue('fieldTitle', stashedFieldTitleRef.current);
          stashedFieldTitleRef.current = null;
        }
      }
    } else if (!isNextNew && parentColumnId === NEW_PARENT_COLUMN_ID) {
      dispatch(setNewParentField(null));
    }
    if (nextParentColumnId && !isNextNew) {
      loadChildrenForParent(nextParentColumnId);
    } else {
      pendingChildColumnRef.current = null;
    }
    dispatch(setParentColumnId(nextParentColumnId));
  };

  const handleFieldTypeChange = (selectedValue: CustomFieldsTypes) => {
    // Always apply the Type selection immediately so the dropdown never looks
    // "stuck". Destructive type changes are confirmed later on Update.
    dispatch(setCustomFieldType(selectedValue));

    if (selectedValue === 'dependent_selection') {
      if (eligibleParentColumns.length > 0) {
        selectParentColumn(eligibleParentColumns[0].id || null);
      } else {
        selectParentColumn(NEW_PARENT_COLUMN_ID);
      }
    } else {
      if (stashedFieldTitleRef.current !== null) {
        mainForm.setFieldValue('fieldTitle', stashedFieldTitleRef.current);
        stashedFieldTitleRef.current = null;
      }
      dispatch(setParentColumnId(null));
      dispatch(setNewParentField(null));
      stashedSelectionsRef.current = null;
      pendingChildColumnRef.current = null;
    }

    mainForm.setFieldValue('fieldType', selectedValue);
    previousTypeValueRef.current = selectedValue;
  };

  const resetModalData = () => {
    stashedFieldTitleRef.current = null;
    mainForm.resetFields();
    previousTypeValueRef.current = 'text';
    dispatch(resetCustomFieldValues());
    dispatch(setCustomColumnModalAttributes({ modalType: 'create', columnId: null }));
  };

  // Prefill form + redux field-type state when opened for editing (mirrors the
  // Modal's previous afterOpenChange behavior, but runs on mount instead).
  useEffect(() => {
    if (isEditMode && openedColumn) {
      const storedType =
        openedColumn.custom_column_obj?.fieldType || openedColumn.field_type || 'people';
      const openedParentColumnId =
        storedType === 'selection' ? openedColumn.custom_column_obj?.parentColumnId || null : null;
      const uiType = toUiCustomFieldType(storedType, openedParentColumnId);

      dispatch(setCustomFieldType(uiType));
      dispatch(setParentColumnId(null));
      dispatch(setNewParentField(null));

      if (storedType === 'number') {
        dispatch(setCustomFieldNumberType(openedColumn.custom_column_obj?.numberType || 'formatted'));
        dispatch(setDecimals(openedColumn.custom_column_obj?.decimals || 0));
        dispatch(setLabel(openedColumn.custom_column_obj?.label || ''));
        dispatch(setLabelPosition(openedColumn.custom_column_obj?.labelPosition || 'left'));
      } else if (storedType === 'formula') {
        dispatch(setExpression(openedColumn.custom_column_obj?.expression || 'add'));
        dispatch(setFirstNumericColumn(openedColumn.custom_column_obj?.firstNumericColumn || null));
        dispatch(setSecondNumericColumn(openedColumn.custom_column_obj?.secondNumericColumn || null));
      } else if (storedType === 'selection') {
        if (Array.isArray(openedColumn.custom_column_obj?.selectionsList)) {
          dispatch(setSelectionsList(openedColumn.custom_column_obj.selectionsList));
        }
        dispatch(setParentColumnId(openedParentColumnId));
      } else if (storedType === 'labels') {
        if (Array.isArray(openedColumn.custom_column_obj?.labelsList)) {
          dispatch(setLabelsList(openedColumn.custom_column_obj.labelsList));
        }
      }

      previousTypeValueRef.current = uiType;

      mainForm.setFieldsValue({
        fieldTitle: openedColumn.name || openedColumn.custom_column_obj?.fieldTitle,
        fieldType: uiType,
        numberType: openedColumn.custom_column_obj?.numberType,
        decimals: openedColumn.custom_column_obj?.decimals,
        label: openedColumn.custom_column_obj?.label,
        labelPosition: openedColumn.custom_column_obj?.labelPosition,
        previewValue: openedColumn.custom_column_obj?.previewValue,
        expression: openedColumn.custom_column_obj?.expression,
        firstNumericColumn: openedColumn.custom_column_obj?.firstNumericColumn,
        secondNumericColumn: openedColumn.custom_column_obj?.secondNumericColumn,
      });
    } else {
      resetModalData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customColumnModalType, customColumnId, openedColumn?.key]);

  const handleDeleteColumn = async () => {
    const columnUUID =
      customColumnId ||
      openedColumn?.uuid ||
      openedColumn?.id ||
      openedColumn?.custom_column_obj?.uuid ||
      openedColumn?.custom_column_obj?.id;

    if (!customColumnId || !columnUUID) {
      return;
    }

    try {
      await tasksCustomColumnsService.deleteCustomColumn(columnUUID);
      dispatch(deleteCustomColumnFromTaskManagement(customColumnId));
      dispatch(deleteCustomColumnFromColumns(customColumnId));
      resetModalData();

      if (projectId) {
        dispatch(fetchTaskListColumns(projectId));
        dispatch(fetchTasksV3(projectId));
      }
      onDone();
    } catch (error) {
      logger.error('Error deleting custom column:', error);
    }
  };

  // Always hides the column — never toggles back to visible from this button.
  // Use the Fields dropdown (Show Fields) to make a hidden column visible again.
  const handleHideColumn = () => {
    if (!customColumnId || !openedColumn) return;

    const col = openedColumn;
    const colKey = col.key as string | undefined;
    const colUUID: string = (col as any).uuid || customColumnId;

    if (!isHidden(colUUID)) {
      toggleVisibility(colUUID);
    }

    dispatch(
      updateCustomColumnPinned({
        columnId: colUUID,
        columnKey: colKey,
        isVisible: false,
      })
    );

    if (colKey) {
      dispatch(toggleColumnVisibility(colKey));
      dispatch(toggleColumnVisibilityV2(colKey));
    }

    socket?.emit(SocketEvents.CUSTOM_COLUMN_PINNED_CHANGE.toString(), {
      column_id: colUUID,
      project_id: projectId,
      is_visible: false,
    });

    resetModalData();
    onDone();
  };

  const createNewParentLabel = t('customColumns.dependentSelection.createNewParent', {
    defaultValue: '+ Create new parent column',
  });
  const dependentSelectionTypeLabel = t('customColumns.fieldTypes.dependent_selection', {
    defaultValue: 'Dependent Selection',
  });

  const typeSelectOptions: Array<{ value: CustomFieldsTypes; label: string }> = [
    {
      value: 'people',
      label: t('customColumns.fieldTypes.people', { defaultValue: 'People' }),
    },
    {
      value: 'text',
      label: t('customColumns.fieldTypes.text', { defaultValue: 'Text' }),
    },
    {
      value: 'number',
      label: t('customColumns.fieldTypes.number', { defaultValue: 'Number' }),
    },
    {
      value: 'date',
      label: t('customColumns.fieldTypes.date', { defaultValue: 'Date' }),
    },
    {
      value: 'selection',
      label: t('customColumns.fieldTypes.selection', { defaultValue: 'Selection' }),
    },
    {
      value: 'dependent_selection',
      label: dependentSelectionTypeLabel,
    },
  ];

  const buildSelectionsPayload = (apiFieldType: string, effectiveParentId: string | null) => {
    if (apiFieldType !== 'selection') return [];
    return selectionsList
      .filter(selection => selection.selection_name.trim() !== '')
      .map((selection, index) => ({
        selection_id: selection.selection_id,
        selection_name: selection.selection_name.trim(),
        selection_color: selection.selection_color,
        selection_order: index,
        parent_selection_id: effectiveParentId ? selection.parent_selection_id || null : null,
      }));
  };

  const executeUpdateColumn = async (
    value: any,
    resolvedUiType: CustomFieldsTypes,
    effectiveParentId: string | null
  ) => {
    const updateColumnUUID =
      customColumnId ||
      openedColumn?.uuid ||
      openedColumn?.id ||
      openedColumn?.custom_column_obj?.uuid ||
      openedColumn?.custom_column_obj?.id;

    if (!updateColumnUUID) {
      setIsSubmitting(false);
      return;
    }

    const apiFieldType = toApiCustomFieldType(resolvedUiType);

    try {
      const configuration = {
        field_title: value.fieldTitle,
        field_type: apiFieldType,
        number_type: value.numberType,
        decimals: value.decimals,
        label: value.label,
        label_position: value.labelPosition,
        preview_value: value.previewValue,
        expression: value.expression,
        first_numeric_column_key: value.firstNumericColumn?.key,
        second_numeric_column_key: value.secondNumericColumn?.key,
        parent_column_id: apiFieldType === 'selection' ? effectiveParentId : null,
        selections_list: buildSelectionsPayload(
          apiFieldType,
          apiFieldType === 'selection' ? effectiveParentId : null
        ),
        labels_list:
          apiFieldType === 'labels'
            ? labelsList.map((labelItem, index) => ({
                label_id: labelItem.label_id,
                label_name: labelItem.label_name,
                label_color: labelItem.label_color,
                label_order: index,
              }))
            : [],
      };

      const response = await tasksCustomColumnsService.updateCustomColumn(updateColumnUUID, {
        name: value.fieldTitle,
        field_type: apiFieldType,
        width: 150,
        is_visible: true,
        configuration,
      });
      if (!response.done) {
        message.error(response.message || t('customColumns.modal.updateErrorMessage', {
          defaultValue: 'Failed to update custom column',
        }));
        setIsSubmitting(false);
        return;
      }
      await consumeUnclaimedChildColumn(apiFieldType === 'selection' ? effectiveParentId : null);

      resetModalData();
      message.success(
        t('customColumns.modal.updateSuccessMessage', {
          defaultValue: 'Custom column updated successfully',
        })
      );

      if (projectId) {
        dispatch(fetchTaskListColumns(projectId));
        dispatch(fetchTasksV3(projectId));
        socket?.emit(SocketEvents.CUSTOM_COLUMN_CREATED.toString(), JSON.stringify({ project_id: projectId }));
      }
      setIsSubmitting(false);
      onDone();
    } catch (error) {
      logger.error('Error updating custom column:', error);
      message.error(
        t('customColumns.modal.updateErrorMessage', {
          defaultValue: 'Failed to update custom column',
        })
      );
      setIsSubmitting(false);
    }
  };

  /**
   * "Create new parent field": two visible Selection columns are created together.
   *  - Parent column, titled with the "Parent field title", holds the parent options.
   *  - Child column, titled with the "Field title", holds the child options; each child option is
   *    linked to a parent option and the column points at the parent column.
   * The parent column is always new. The child column is new too, except when the opened column is
   * a fresh empty Text column (just added with "+"): that one is turned into the child column.
   * Any other opened column is never changed.
   */
  const handleSaveParentAndChildColumns = async (value: any) => {
    const reuseOpenedColumn = isOpenedColumnEmptyText();
    const parentName = newParentField?.name.trim() || '';
    const parentSelections = (newParentField?.selections || []).filter(
      selection => selection.selection_name.trim() !== ''
    );

    if (!parentName || parentSelections.length === 0) {
      message.error(
        t('customColumns.dependentSelection.newParentIncomplete', {
          defaultValue: 'Give the new parent column a title and at least one option.',
        })
      );
      return;
    }

    const childColumnName: string = value.fieldTitle;
    let createdParentColumnUuid: string | null = null;

    setIsSubmitting(true);
    try {
      const parentConfiguration = {
        field_title: parentName,
        field_type: 'selection',
        parent_column_id: null,
        selections_list: parentSelections.map((selection, index) => ({
          selection_id: selection.selection_id,
          selection_name: selection.selection_name.trim(),
          selection_color: selection.selection_color,
          selection_order: index,
        })),
        labels_list: [],
      };

      // 1) Parent column (always a new, visible Selection column).
      const parentRes = await tasksCustomColumnsService.createCustomColumn(projectId || '', {
        name: parentName,
        key: nanoid(),
        field_type: 'selection',
        width: 120,
        is_visible: true,
        configuration: parentConfiguration,
      });
      if (!parentRes.done || !parentRes.body?.id) {
        message.error(parentRes.message || t('customColumns.modal.createErrorMessage'));
        return;
      }
      const parentColumnUuid = parentRes.body.id as string;
      createdParentColumnUuid = parentColumnUuid;

      // 2) Child column (visible Selection column pointing at the parent).
      const childConfiguration = {
        field_title: childColumnName,
        field_type: 'selection',
        parent_column_id: parentColumnUuid,
        selections_list: buildSelectionsPayload('selection', parentColumnUuid),
        labels_list: [],
      };

      const childRes =
        reuseOpenedColumn && editingColumnUuid
          ? await tasksCustomColumnsService.updateCustomColumn(editingColumnUuid, {
              name: childColumnName,
              field_type: 'selection',
              width: 150,
              is_visible: true,
              configuration: childConfiguration,
            })
          : await tasksCustomColumnsService.createCustomColumn(projectId || '', {
              name: childColumnName,
              key: nanoid(),
              field_type: 'selection',
              width: 120,
              is_visible: true,
              configuration: childConfiguration,
            });
      if (!childRes.done) {
        // Keep the two columns in sync: undo the parent column when the child could not be saved.
        await tasksCustomColumnsService.deleteCustomColumn(parentColumnUuid).catch(error => {
          logger.error('Error rolling back parent column:', error);
        });
        createdParentColumnUuid = null;
        message.error(childRes.message || t('customColumns.modal.createErrorMessage'));
        return;
      }

      stashedSelectionsRef.current = null;
      pendingChildColumnRef.current = null;
      resetModalData();
      trackMixpanelEvent(evt_custom_field_create, {
        project_id: projectId,
        field_type: 'selection',
        is_cascading: true,
      });
      message.success(
        reuseOpenedColumn
          ? t('customColumns.modal.updateSuccessMessage', {
              defaultValue: 'Custom column updated successfully',
            })
          : t('customColumns.modal.createSuccessMessage')
      );
      socket?.emit(
        SocketEvents.CUSTOM_COLUMN_CREATED.toString(),
        JSON.stringify({ project_id: projectId })
      );
      if (projectId) {
        dispatch(fetchTaskListColumns(projectId));
        dispatch(fetchTasksV3(projectId));
      }
      onDone();
    } catch (error) {
      logger.error('Error saving parent and child columns:', error);
      if (createdParentColumnUuid) {
        await tasksCustomColumnsService.deleteCustomColumn(createdParentColumnUuid).catch(() => undefined);
      }
      message.error(t('customColumns.modal.createErrorMessage'));
    } finally {
      setIsSubmitting(false);
    }
  };

  // A Selection column that other columns depend on is the parent half of a Dependent Selection,
  // so its read-only type is shown as "Dependent Selection" to avoid confusing the user.
  const readOnlyTypeKey: CustomFieldsTypes =
    originalFieldType === 'selection' && hasDependentColumns
      ? 'dependent_selection'
      : originalFieldType;

  const handleFormSubmit = async (formValue: any) => {
    if (isSubmitting) return;

    // Prefer the Type shown in the form (what the user selected). Fall back to
    // Redux / original when the Type control is read-only.
    const uiFieldType = (
      isTypeChangeAllowed
        ? formValue.fieldType || customFieldType || originalFieldType
        : originalFieldType
    ) as CustomFieldsTypes;
    const apiFieldType = toApiCustomFieldType(uiFieldType);
    const value = {
      ...formValue,
      fieldTitle:
        (typeof formValue.fieldTitle === 'string' && formValue.fieldTitle.trim()) ||
        // A new parent creates a separate child column, so never fall back to the opened name.
        (isCreatingNewParent && !isOpenedColumnEmptyText()
          ? ''
          : openedColumn?.name || openedColumn?.custom_column_obj?.fieldTitle) ||
        '',
      fieldType: apiFieldType,
    };

    if (!value.fieldTitle) {
      message.error(t('customColumns.modal.fieldTitleRequired', { defaultValue: 'Field title is required' }));
      return;
    }

    if (uiFieldType === 'dependent_selection' && !parentColumnId) {
      message.error(
        t('customColumns.dependentSelection.parentRequired', {
          defaultValue: 'Choose a parent column, or create a new parent column.',
        })
      );
      return;
    }

    const effectiveParentId: string | null =
      uiFieldType === 'dependent_selection' && parentColumnId !== NEW_PARENT_COLUMN_ID
        ? parentColumnId
        : null;

    const editColumnId =
      customColumnId ||
      openedColumn?.uuid ||
      openedColumn?.id ||
      openedColumn?.custom_column_obj?.uuid ||
      openedColumn?.custom_column_obj?.id ||
      null;

    try {
      if (uiFieldType === 'dependent_selection' && isCreatingNewParent) {
        await handleSaveParentAndChildColumns(value);
        return;
      }

      if (customColumnModalType === 'create') {
        setIsSubmitting(true);
        const columnKey = nanoid();

        const newColumn: CustomTableColumnsType = {
          key: columnKey,
          name: value.fieldTitle,
          columnHeader: <CustomColumnHeader columnKey={columnKey} columnName={value.fieldTitle} />,
          width: 120,
          isVisible: true,
          custom_column: true,
          custom_column_obj: {
            ...value,
            fieldType: apiFieldType,
            labelsList: apiFieldType === 'labels' ? labelsList : [],
            selectionsList: apiFieldType === 'selection' ? selectionsList : [],
            parentColumnId: effectiveParentId,
          },
        };

        const configuration = {
          field_title: value.fieldTitle,
          field_type: apiFieldType,
          number_type: value.numberType,
          decimals: value.decimals,
          label: value.label,
          label_position: value.labelPosition,
          preview_value: value.previewValue,
          expression: value.expression,
          first_numeric_column_key: value.firstNumericColumn?.key,
          second_numeric_column_key: value.secondNumericColumn?.key,
          parent_column_id: effectiveParentId,
          selections_list: buildSelectionsPayload(apiFieldType, effectiveParentId),
          labels_list:
            apiFieldType === 'labels'
              ? labelsList.map((labelItem, index) => ({
                  label_id: labelItem.label_id,
                  label_name: labelItem.label_name,
                  label_color: labelItem.label_color,
                  label_order: index,
                }))
              : [],
        };

        try {
          const res = await tasksCustomColumnsService.createCustomColumn(projectId || '', {
            name: value.fieldTitle,
            key: columnKey,
            field_type: apiFieldType,
            width: 120,
            is_visible: true,
            configuration,
          });

          if (res.done) {
            trackMixpanelEvent(evt_custom_field_create, {
              project_id: projectId,
              field_type: apiFieldType,
              is_cascading: Boolean(effectiveParentId),
            });
            if (res.body.id) newColumn.id = res.body.id;
            await consumeUnclaimedChildColumn(effectiveParentId);
            dispatch(addCustomColumn(newColumn));
            socket?.emit(
              SocketEvents.CUSTOM_COLUMN_CREATED.toString(),
              JSON.stringify({ project_id: projectId })
            );
            stashedSelectionsRef.current = null;
            resetModalData();
            message.success(t('customColumns.modal.createSuccessMessage'));

            if (projectId) {
              dispatch(fetchTaskListColumns(projectId));
              dispatch(fetchTasksV3(projectId));
            }
            setIsSubmitting(false);
            onDone();
          } else {
            if (res.message) message.error(res.message);
            else message.error(t('customColumns.modal.createErrorMessage'));
            setIsSubmitting(false);
          }
        } catch (error) {
          logger.error('Error creating custom column:', error);
          message.error(t('customColumns.modal.createErrorMessage'));
          setIsSubmitting(false);
        }
      } else if (isEditMode && editColumnId) {
        if (isTypeChangeAllowed && apiFieldType !== toApiCustomFieldType(originalFieldType)) {
          Modal.confirm({
            title: t('customColumns.modal.changeTypeSaveConfirmTitle', { defaultValue: 'Confirm column type change' }),
            icon: <ExclamationCircleFilled style={{ color: token.colorError }} />,
            content: t('customColumns.modal.changeTypeSaveConfirmDescription', {
              defaultValue: 'All existing data in this column will be permanently deleted and cannot be reverted. Are you sure you want to proceed?',
            }),
            okText: t('customColumns.modal.updateAndDeleteButton', { defaultValue: 'Update and delete' }),
            okButtonProps: { danger: true },
            cancelText: t('customColumns.modal.cancelButton', { defaultValue: 'Cancel' }),
            onOk: async () => {
              setIsSubmitting(true);
              await executeUpdateColumn(value, uiFieldType, effectiveParentId);
            },
          });
          return;
        }
        setIsSubmitting(true);
        await executeUpdateColumn(value, uiFieldType, effectiveParentId);
      } else {
        logger.error('Custom column update skipped: missing column id', {
          customColumnModalType,
          customColumnId,
          editColumnId,
        });
        message.error(
          t('customColumns.modal.updateErrorMessage', {
            defaultValue: 'Failed to update custom column',
          })
        );
      }
    } catch (error) {
      logger.error('error in custom column form', error);
      setIsSubmitting(false);
    }
  };

  const handleCancel = () => {
    pendingChildColumnRef.current = null;
    resetModalData();
    onDone();
  };

  return (
    <div>
      <Form
        form={mainForm}
        layout="vertical"
        onFinish={handleFormSubmit}
        initialValues={
          customColumnModalType === 'create'
            ? {
              fieldType,
              numberType,
              decimals,
              label,
              labelPosition,
              previewValue,
              expression,
              firstNumericColumn,
              secondNumericColumn,
            }
            : {
              fieldTitle: openedColumn?.custom_column_obj.fieldTitle,
              fieldType: openedColumn?.custom_column_obj.fieldType,
              numberType: openedColumn?.custom_column_obj.numberType,
              decimals: openedColumn?.custom_column_obj.decimals,
              label: openedColumn?.custom_column_obj.label,
              labelPosition: openedColumn?.custom_column_obj.labelPosition,
              previewValue: openedColumn?.custom_column_obj.previewValue,
              expression: openedColumn?.custom_column_obj.expression,
              firstNumericColumn: openedColumn?.custom_column_obj.firstNumericColumn,
              secondNumericColumn: openedColumn?.custom_column_obj.secondNumericColumn,
            }
        }
      >
        <Flex gap={16}>
          <Form.Item
            name={'fieldTitle'}
            label={<Typography.Text>{t('customColumns.modal.fieldTitle')}</Typography.Text>}
            layout="vertical"
            rules={[{ required: true, message: t('customColumns.modal.fieldTitleRequired') }]}
            required={false}
            style={{ flex: 1, minWidth: 0 }}
          >
            <Input placeholder={t('customColumns.modal.columnTitlePlaceholder')} />
          </Form.Item>

          <Form.Item
            name={'fieldType'}
            label={<Typography.Text>{t('customColumns.modal.type')}</Typography.Text>}
            layout="vertical"
            style={{ width: 200, flexShrink: 0 }}
            extra={
              isEditMode && !isTypeChangeAllowed ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {hasDependentColumns
                    ? t('customColumns.dependentSelection.hasDependentsTypeHint', {
                        defaultValue:
                          '{{fields}} depends on this field, so its type cannot be changed.',
                        fields: dependentColumnNames.join(', '),
                      })
                    : t('customColumns.modal.typeCannotBeChanged', {
                        defaultValue: 'Column type cannot be changed after creation.',
                      })}
                </Typography.Text>
              ) : undefined
            }
          >
            {isEditMode && !isTypeChangeAllowed ? (
              <Typography.Text aria-readonly="true">
                {t(`customColumns.fieldTypes.${readOnlyTypeKey}`, {
                  defaultValue: readOnlyTypeKey,
                })}
              </Typography.Text>
            ) : (
              <Select
                options={typeSelectOptions}
                listHeight={420}
                onChange={value => handleFieldTypeChange(value as CustomFieldsTypes)}
                popupMatchSelectWidth={false}
              />
            )}
          </Form.Item>
        </Flex>

        {isDependentSelectionUi && (
          <Form.Item
            label={
              <Typography.Text>
                {t('customColumns.dependentSelection.parentField', {
                  defaultValue: 'Parent column',
                })}
              </Typography.Text>
            }
            extra={
              hasDependentColumns ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('customColumns.dependentSelection.hasDependentsHint', {
                    defaultValue:
                      '{{fields}} depends on this field, so it cannot depend on another field.',
                    fields: dependentColumnNames.join(', '),
                  })}
                </Typography.Text>
              ) : !parentColumnId ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('customColumns.dependentSelection.chooseParentHint', {
                    defaultValue:
                      'Choose an existing Selection column above, or create a brand-new parent column, to start grouping options under its values.',
                  })}
                </Typography.Text>
              ) : isCreatingNewParent ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {originalParentColumnId
                    ? t('customColumns.dependentSelection.newParentTogetherHint', {
                        defaultValue:
                          'This creates a brand-new Selection field alongside this one when you save.it will also appear as its own column.',
                      })
                    : t('customColumns.dependentSelection.newParentSingleColumnHint', {
                        defaultValue:
                          'Saves one column with the parent options. A Dependent Selection you add later can pick this column as its parent and create its own child options under each parent option.',
                      })}
                </Typography.Text>
              ) : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('customColumns.dependentSelection.parentNote', {
                    defaultValue:
                      "Options are grouped by {{parent}}. A task's choices here narrow to whichever group matches its {{parent}} value.",
                    parent: selectedParentColumn
                      ? getTaskCustomFieldDisplayName(selectedParentColumn)
                      : '',
                  })}
                </Typography.Text>
              )
            }
          >
            <Select
              value={parentColumnId || undefined}
              placeholder={t('customColumns.dependentSelection.chooseParent', {
                defaultValue: '— Choose —',
              })}
              disabled={hasDependentColumns}
              onChange={selectedValue => selectParentColumn(selectedValue || null)}
              options={[
                ...eligibleParentColumns.map(column => ({
                  value: column.id,
                  label: getTaskCustomFieldDisplayName(column),
                })),
                {
                  value: NEW_PARENT_COLUMN_ID,
                  label: (
                    <span style={{ color: token.colorPrimary }}>{createNewParentLabel}</span>
                  ),
                },
              ]}
            />
          </Form.Item>
        )}

        {customFieldType === 'key' && <KeyTypeColumn />}
        {customFieldType === 'number' && <NumberTypeColumn />}
        {customFieldType === 'formula' && <FormulaTypeColumn />}
        {customFieldType === 'labels' && <LabelTypeColumn />}
        {customFieldType === 'selection' && <SelectionTypeColumn canAddSelections={!hasDependentColumns} />}
        {isDependentSelectionUi && (isCreatingNewParent || parentColumnId) && (
          // Only the parent/child option sections scroll, so the title, type and parent field at
          // the top of the modal (and the footer actions) always stay in view.
          <div
            style={{
              maxHeight: 'max(120px, calc(100vh - 400px))',
              overflowY: 'auto',
              paddingRight: 8,
            }}
          >
            {isCreatingNewParent && <NewParentFieldEditor />}
            {parentColumnId && <DependentSelectionTypeColumn parentColumn={parentColumnForEditor} />}
          </div>
        )}

        <Divider style={{ margin: '20px 0 16px' }} />

        <Flex align="center" justify="space-between">
          <div>
            {customColumnModalType === 'edit' && customColumnId && (
              <Flex gap={8}>
                <Tooltip
                  title={t('customColumns.modal.hideFromTaskList', {
                    defaultValue: 'Hide from task list',
                  })}
                >
                  <Button
                    size="small"
                    type="text"
                    aria-label={t('customColumns.modal.hideFromTaskList', {
                      defaultValue: 'Hide from task list',
                    })}
                    icon={<EyeInvisibleOutlined />}
                    onClick={handleHideColumn}
                  />
                </Tooltip>

                {hasDependentColumns ? (
                  <Tooltip
                    title={t('customColumns.dependentSelection.deleteBlocked', {
                      defaultValue:
                        "Can't delete this field because {{fields}} depends on it. Remove that dependency first.",
                      fields: dependentColumnNames.join(', '),
                    })}
                  >
                    <Button
                      size="small"
                      type="text"
                      danger
                      disabled
                      aria-label={t('customColumns.modal.deleteButton', { defaultValue: 'Delete' })}
                      icon={<DeleteOutlined />}
                    />
                  </Tooltip>
                ) : (
                  <Popconfirm
                    title={t('customColumns.modal.deleteConfirmTitle')}
                    description={t('customColumns.modal.deleteConfirmDescription')}
                    icon={<ExclamationCircleFilled style={{ color: token.colorError }} />}
                    onConfirm={handleDeleteColumn}
                    okText={t('customColumns.modal.deleteButton', { defaultValue: 'Delete' })}
                    cancelText={t('customColumns.modal.cancelButton')}
                    okButtonProps={{ danger: true }}
                  >
                    <Tooltip title={t('customColumns.modal.deleteButton', { defaultValue: 'Delete' })}>
                      <Button
                        size="small"
                        type="text"
                        danger
                        aria-label={t('customColumns.modal.deleteButton', { defaultValue: 'Delete' })}
                        icon={<DeleteOutlined />}
                      />
                    </Tooltip>
                  </Popconfirm>
                )}
              </Flex>
            )}
          </div>

          <Flex gap={8}>
            <Button size="small" onClick={handleCancel}>
              {t('customColumns.modal.cancelButton')}
            </Button>
            <Button
              type="primary"
              size="small"
              htmlType="submit"
              loading={isSubmitting}
              disabled={isSubmitting}
            >
              {customColumnModalType === 'create'
                ? t('customColumns.modal.createButton')
                : t('customColumns.modal.updateButton')}
            </Button>
          </Flex>
        </Flex>
      </Form>
    </div>
  );
};

export default CustomColumnFormContent;
