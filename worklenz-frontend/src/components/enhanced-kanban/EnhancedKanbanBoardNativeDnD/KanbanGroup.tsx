import React, { memo, useMemo, useState, useRef, useEffect } from 'react';
import type { InputRef } from 'antd';
import { useAppSelector } from '@/hooks/useAppSelector';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import { ITaskListGroup } from '@/types/tasks/taskList.types';
import TaskCard from './TaskCard';
import { themeWiseColor } from '@/utils/themeWiseColor';
import EnhancedKanbanCreateTaskCard from '../EnhancedKanbanCreateTaskCard';
import { useTranslation } from 'react-i18next';
import { useAuthService } from '@/hooks/useAuth';
import useIsProjectManager from '@/hooks/useIsProjectManager';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { ITaskStatusUpdateModel } from '@/types/tasks/task-status-update-model.types';
import { statusApiService } from '@/api/taskAttributes/status/status.api.service';
import { fetchStatuses } from '@/features/taskAttributes/taskStatusSlice';
import logger from '@/utils/errorLogger';
import { evt_project_board_column_setting_click } from '@/shared/worklenz-analytics-events';
import { phasesApiService } from '@/api/taskAttributes/phases/phases.api.service';
import { ITaskPhase } from '@/types/tasks/taskPhase.types';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { decodeHtmlEntities } from '@/utils/html-entities';
import {
  EXISTING_STATUS_PER_CATEGORY_ERROR,
  findSameCategoryReplacementStatus,
  isLastStatusInCategory,
} from '@/utils/status-delete-same-category';
import {
  deleteStatusToggleDrawer,
  seletedStatusCategory,
} from '@/features/projects/status/DeleteStatusSlice';
import {
  fetchEnhancedKanbanGroups,
  IGroupBy,
  toggleGroupCollapse,
} from '@/features/enhanced-kanban/enhanced-kanban.slice';
import { Modal, Dropdown, Badge, Tooltip, Input } from '@/shared/antd-imports';
// @ts-ignore: Heroicons module types
import {
  EllipsisHorizontalIcon,
  PencilIcon,
  ArrowPathIcon,
  TrashIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from '@heroicons/react/24/outline';
import { softColorVars } from '@/utils/soft-color';
import useTaskCreationPermission from '@/hooks/useTaskCreationPermission';
import { UNASSIGNED_GROUP_ID } from '@/utils/assign-task-to-member';
import { openCreateIssueModal } from '@/features/projects/singleProject/create-issue/create-issue-modal.slice';

// Simple Portal component - removed as it's no longer used

const ExampleKanbanCards = ({
  isDarkMode,
  onClick,
}: {
  isDarkMode: boolean;
  onClick: () => void;
}) => {
  const { t } = useTranslation('kanban-board');
  const [showText, setShowText] = useState(false);

  const exampleNames = [
    t('exampleTasks.task1', { defaultValue: 'Define project scope' }),
    t('exampleTasks.task2', { defaultValue: 'Review with stakeholders' }),
    t('exampleTasks.task3', { defaultValue: 'Schedule kickoff' }),
  ];
  const egPrefix = t('exampleTasks.prefix', { defaultValue: 'e.g.' });

  useEffect(() => {
    const timer = setTimeout(() => setShowText(true), 350);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div style={{ padding: 8 }}>
      {exampleNames.map((name, i) => (
        <div
          key={i}
          className="enhanced-kanban-task-card"
          style={{
            display: 'block',
            position: 'relative',
            cursor: 'text',
            background: isDarkMode ? '#181a20' : '#fff',
            color: isDarkMode ? '#dddfe3' : '#15171c',
          }}
          onClick={onClick}
        >
          {/* Labels row — empty, matches height of a card with no labels */}
          <div style={{ display: 'flex', gap: 4, marginBottom: 4, minHeight: 0 }} />

          {/* Title row */}
          <div className="task-content" style={{ display: 'flex', alignItems: 'center' }}>
            <div
              className="task-title"
              style={{
                opacity: showText ? 0.45 : 0,
                transition: 'opacity 0.25s ease-in',
                marginBottom: 4,
                color: isDarkMode ? '#9ba2b0' : '#9ba2b0',
              }}
            >
              {egPrefix} {name}
            </div>
          </div>

          {/* Bottom row: date left, assignee placeholder right */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              opacity: showText ? 0.25 : 0,
              transition: 'opacity 0.25s ease-in',
            }}
          >
            <div style={{ fontSize: 11, color: isDarkMode ? '#6c7382' : '#a2a7b2' }}>—</div>
            <div
              style={{
                width: 24,
                height: 24,
                borderRadius: '50%',
                backgroundColor: isDarkMode ? '#2f333d' : '#ebecef',
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
};

interface KanbanGroupProps {
  group: ITaskListGroup;
  onGroupDragStart: (e: React.DragEvent, groupId: string) => void;
  onGroupDragOver: (e: React.DragEvent) => void;
  onGroupDrop: (e: React.DragEvent, groupId: string) => void;
  onTaskDragStart: (e: React.DragEvent, taskId: string, groupId: string) => void;
  onTaskDragOver: (e: React.DragEvent, groupId: string, taskIdx: number | null) => void;
  onTaskDrop: (e: React.DragEvent, groupId: string, taskIdx: number | null) => void;
  onDragEnd: (e: React.DragEvent) => void;
  hoveredTaskIdx: number | null;
  hoveredGroupId: string | null;
}

const KanbanGroup: React.FC<KanbanGroupProps> = memo(
  ({
    group,
    onGroupDragStart,
    onGroupDragOver,
    onGroupDrop,
    onTaskDragStart,
    onTaskDragOver,
    onTaskDrop,
    onDragEnd,
    hoveredTaskIdx,
    hoveredGroupId,
  }) => {
    const isOwnerOrAdmin = useAuthService().isOwnerOrAdmin();
    const [isEditable, setIsEditable] = useState(false);
    const isProjectManager = useIsProjectManager();
    const { canCreateTask: canCreateTaskPermission } = useTaskCreationPermission();
    const [name, setName] = useState(group.name);
    const inputRef = useRef<InputRef>(null);
    const [dropdownVisible, setDropdownVisible] = useState(false);
    const [isChangingCategory, setIsChangingCategory] = useState(false);
    const themeMode = useAppSelector(state => state.themeReducer.mode);
    const dispatch = useAppDispatch();
    const { projectId, project } = useAppSelector(state => state.projectReducer);
    const { groupBy, collapsedGroups } = useAppSelector(state => state.enhancedKanbanReducer);
    const { statusCategories, status } = useAppSelector(state => state.taskStatusReducer);
    const phaseList = useAppSelector(state => state.phaseReducer.phaseList);
    const isSoftwareProject = isSoftwareProjectType(project?.project_type);
    const canCreateTask = canCreateTaskPermission;
    const { trackMixpanelEvent } = useMixpanelTracking();
    const [showNewCardTop, setShowNewCardTop] = useState(false);
    const [showNewCardBottom, setShowNewCardBottom] = useState(false);
    const { t } = useTranslation('kanban-board');

    // Track if user is dragging (to prevent click-to-expand during drag)
    const [isDragging, setIsDragging] = useState(false);
    const dragStartPos = useRef<{ x: number; y: number } | null>(null);
    const dragTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    // Check if this group is collapsed
    const isCollapsed = collapsedGroups[group.id] || false;

    const handleToggleCollapse = (e: React.MouseEvent) => {
      e.stopPropagation();
      dispatch(toggleGroupCollapse(group.id));
    };

    // Handle drag start - track position and set dragging state
    const handleHeaderDragStart = (e: React.DragEvent) => {
      setIsDragging(true);
      dragStartPos.current = { x: e.clientX, y: e.clientY };
      onGroupDragStart(e, group.id);
    };

    // Handle drag end - reset dragging state after a small delay
    const handleHeaderDragEnd = (e: React.DragEvent) => {
      onDragEnd(e);

      // Clear any existing timeout
      if (dragTimeoutRef.current) {
        clearTimeout(dragTimeoutRef.current);
      }

      // Reset dragging state after a small delay to prevent click event
      dragTimeoutRef.current = setTimeout(() => {
        setIsDragging(false);
        dragStartPos.current = null;
      }, 100);
    };

    // Cleanup timeout on unmount
    useEffect(() => {
      return () => {
        if (dragTimeoutRef.current) {
          clearTimeout(dragTimeoutRef.current);
        }
      };
    }, []);

    // Handle click - only expand if not dragging
    const handleHeaderClick = (e: React.MouseEvent) => {
      e.stopPropagation();

      // Don't expand if user was dragging
      if (isDragging) {
        return;
      }

      // When collapsed, clicking anywhere expands
      if (isCollapsed) {
        handleToggleCollapse(e);
      } else if (
        (isProjectManager || isOwnerOrAdmin) &&
        group.name !== t('unmapped') &&
        groupBy !== IGroupBy.ASSIGNEE
      ) {
        setIsEditable(true);
      }
    };

    const headerBackgroundColor = useMemo(() => {
      if (themeMode === 'dark') {
        return group.color_code_dark || group.color_code || '#1e1e1e';
      }
      return group.color_code || '#f5f5f5';
    }, [themeMode, group.color_code, group.color_code_dark]);
    // Column headers stay neutral; the saved color shows on the dot.
    const headerTextColor = 'var(--wl-text)';

    const updateStatus = async (category = group.category_id ?? null) => {
      if (!category || !projectId || !group.id) return;
      const body: ITaskStatusUpdateModel = {
        name: name.trim(),
        project_id: projectId,
        category_id: category,
      };
      const res = await statusApiService.updateStatus(group.id, body, projectId);
      if (res.done) {
        dispatch(fetchEnhancedKanbanGroups(projectId));
        dispatch(fetchStatuses(projectId));
        setName(name.trim());
      } else {
        setName(group.name);
        logger.error('Error updating status', res.message);
      }
    };

    const handleChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const taskName = e.target.value;
      setName(taskName);
    };

    const handleBlur = async () => {
      setIsEditable(false);
      if (name === group.name) return;
      if (name === t('untitledSection')) {
        dispatch(fetchEnhancedKanbanGroups(projectId ?? ''));
      }

      if (!projectId || !group.id) return;

      if (groupBy === IGroupBy.STATUS) {
        await updateStatus();
      }

      if (groupBy === IGroupBy.PHASE) {
        const body = {
          id: group.id,
          name: name,
        };

        const res = await phasesApiService.updateNameOfPhase(
          group.id,
          body as ITaskPhase,
          projectId
        );
        if (res.done) {
          trackMixpanelEvent(evt_project_board_column_setting_click, { Rename: 'Phase' });
          dispatch(fetchEnhancedKanbanGroups(projectId));
        }
      }
    };

    const handlePressEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        if (!isSoftwareProject) {
          setShowNewCardTop(true);
          setShowNewCardBottom(false);
        }
        handleBlur();
      }
    };

    const handleDeleteSection = async () => {
      if (!projectId || !group.id) return;

      try {
        if (groupBy === IGroupBy.STATUS) {
          const categoryId = group.category_id ?? '';
          if (isLastStatusInCategory(status, group.id, categoryId)) {
            const categoryName =
              statusCategories.find(c => c.id === categoryId)?.name || 'category';
            Modal.error({
              title: t('cannotDeleteStatus', { defaultValue: 'Cannot Delete Status' }),
              content: t('cannotDeleteStatusMessage', {
                defaultValue:
                  "Cannot delete this status because it would leave the '{{categoryName}}' category empty. Each category must have at least one status.",
                categoryName,
              }),
              okText: t('ok', { defaultValue: 'OK' }),
            });
            return;
          }

          const replacingStatus = findSameCategoryReplacementStatus(
            status,
            group.id,
            categoryId
          );
          if (!replacingStatus?.id) {
            Modal.error({
              title: t('cannotDeleteStatus', { defaultValue: 'Cannot Delete Status' }),
              content: t('cannotDeleteStatusMessage', {
                defaultValue:
                  "Cannot delete this status because it would leave the '{{categoryName}}' category empty. Each category must have at least one status.",
                categoryName:
                  statusCategories.find(c => c.id === categoryId)?.name || 'category',
              }),
              okText: t('ok', { defaultValue: 'OK' }),
            });
            return;
          }

          const res = await statusApiService.deleteStatus(
            group.id,
            projectId,
            replacingStatus.id
          );
          if (
            res.message === EXISTING_STATUS_PER_CATEGORY_ERROR ||
            res.message ===
              'At least one status should exists under each category.'
          ) {
            Modal.error({
              title: t('cannotDeleteStatus', { defaultValue: 'Cannot Delete Status' }),
              content: t('cannotDeleteStatusMessage', {
                defaultValue:
                  "Cannot delete this status because it would leave the '{{categoryName}}' category empty. Each category must have at least one status.",
                categoryName:
                  statusCategories.find(c => c.id === categoryId)?.name || 'category',
              }),
              okText: t('ok', { defaultValue: 'OK' }),
            });
            return;
          }
          if (res.done) {
            dispatch(fetchEnhancedKanbanGroups(projectId));
            dispatch(fetchStatuses(projectId));
          } else {
            dispatch(
              seletedStatusCategory({
                id: group.id,
                name: name,
                category_id: categoryId,
                message: res.message ?? '',
              })
            );
            dispatch(deleteStatusToggleDrawer());
          }
        } else if (groupBy === IGroupBy.PHASE) {
          const res = await phasesApiService.deletePhaseOption(group.id, projectId);
          if (res.done) {
            dispatch(fetchEnhancedKanbanGroups(projectId));
          }
        }
      } catch (error) {
        logger.error('Error deleting section', error);
      }
    };

    const handleRename = () => {
      setIsEditable(true);
      setDropdownVisible(false);
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select(); // Select all text on focus
        }
      }, 100);
    };

    const handleCategoryChange = async (categoryId: string) => {
      if (!projectId || !group.id || isChangingCategory) return;

      const currentCategoryId = group.category_id ?? '';
      if (
        currentCategoryId &&
        categoryId !== currentCategoryId &&
        isLastStatusInCategory(status, group.id, currentCategoryId)
      ) {
        Modal.error({
          title: t('cannotMoveStatus', { defaultValue: 'Cannot Move Status' }),
          content: t('cannotMoveStatusMessage', {
            defaultValue:
              "Cannot move this status because it would leave the '{{categoryName}}' category empty. Each category must have at least one status.",
            categoryName:
              statusCategories.find(c => c.id === currentCategoryId)?.name || 'category',
          }),
          okText: t('ok', { defaultValue: 'OK' }),
        });
        return;
      }

      setIsChangingCategory(true);
      setDropdownVisible(false);
      try {
        await statusApiService.updateStatusCategory(group.id, categoryId, projectId);
        trackMixpanelEvent(evt_project_board_column_setting_click, { 'Change category': 'Status' });
        dispatch(fetchEnhancedKanbanGroups(projectId));
        dispatch(fetchStatuses(projectId));
      } catch (error) {
        logger.error('Error changing category', error);
      } finally {
        setIsChangingCategory(false);
      }
    };

    const handleDelete = () => {
      if (groupBy === IGroupBy.STATUS) {
        const categoryId = group.category_id ?? '';
        if (isLastStatusInCategory(status, group.id, categoryId)) {
          Modal.error({
            title: t('cannotDeleteStatus', { defaultValue: 'Cannot Delete Status' }),
            content: t('cannotDeleteStatusMessage', {
              defaultValue:
                "Cannot delete this status because it would leave the '{{categoryName}}' category empty. Each category must have at least one status.",
              categoryName:
                statusCategories.find(c => c.id === categoryId)?.name || 'category',
            }),
            okText: t('ok', { defaultValue: 'OK' }),
          });
          return;
        }

        const replacingStatus = findSameCategoryReplacementStatus(
          status,
          group.id,
          categoryId
        );
        Modal.confirm({
          title: t('deleteStatusTitle'),
          content: replacingStatus?.name
            ? t('deleteStatusMoveTasksConfirm', {
                defaultValue:
                  "Are you sure you want to delete this status? Its tasks will move to '{{statusName}}' in the same category.",
                statusName: replacingStatus.name,
              })
            : t('deleteStatusContent'),
          okText: t('deleteTaskConfirm'),
          okType: 'danger',
          cancelText: t('deleteTaskCancel'),
          centered: true,
          onOk: async () => {
            await handleDeleteSection();
          },
        });
      } else if (groupBy === IGroupBy.PHASE) {
        Modal.confirm({
          title: t('deletePhaseTitle'),
          content: t('deletePhaseContent'),
          okText: t('deleteTaskConfirm'),
          okType: 'danger',
          cancelText: t('deleteTaskCancel'),
          centered: true,
          onOk: async () => {
            await handleDeleteSection();
          },
        });
      } else {
        Modal.confirm({
          title: t('deleteConfirmationTitle'),
          okText: t('deleteTaskConfirm'),
          okType: 'danger',
          cancelText: t('deleteTaskCancel'),
          centered: true,
          onOk: async () => {
            await handleDeleteSection();
          },
        });
      }
      setDropdownVisible(false);
    };

    // Check if this is the Unmapped phase (should not be editable)
    const isUnmappedPhase = useMemo(() => {
      return (
        groupBy === IGroupBy.PHASE && (group.id === 'Unmapped' || group.name === t('unmapped'))
      );
    }, [groupBy, group.id, group.name, t]);

    const isUnassignedGroup = groupBy === IGroupBy.ASSIGNEE && group.id === UNASSIGNED_GROUP_ID;

    const getCreateIssueTarget = () => {
      if (groupBy === IGroupBy.PHASE) {
        return { sprintId: isUnmappedPhase ? null : group.id };
      }
      const activeSprintId = phaseList.find(phase => phase.sprint_status === 'active')?.id ?? null;
      if (groupBy === IGroupBy.STATUS) {
        return { sprintId: activeSprintId, statusId: group.id };
      }
      return { sprintId: activeSprintId };
    };

    const handleOpenCreateCard = (position: 'top' | 'bottom') => {
      if (!canCreateTask) return;
      if (isSoftwareProject) {
        dispatch(openCreateIssueModal(getCreateIssueTarget()));
        return;
      }
      setShowNewCardTop(position === 'top');
      setShowNewCardBottom(position === 'bottom');
    };

    const displayName = (() => {
      if (isUnmappedPhase && isSoftwareProjectType(project?.project_type)) {
        return t('backlogGroupName', { defaultValue: 'Backlog' });
      }
      if (isUnassignedGroup) {
        return t('unassignedGroupName', { defaultValue: 'Unassigned' });
      }
      return name;
    })();

    // Create dropdown menu items
    const menuItems = useMemo(() => {
      if (!isOwnerOrAdmin && !isProjectManager) return [];

      if (isUnmappedPhase || groupBy === IGroupBy.PRIORITY || groupBy === IGroupBy.ASSIGNEE) {
        return [];
      }

      const items = [
        {
          key: 'rename',
          icon: <PencilIcon className="h-4 w-4" />,
          label:
            groupBy === IGroupBy.STATUS
              ? t('renameStatus')
              : groupBy === IGroupBy.PHASE
                ? t('renamePhase')
                : t('rename'),
          onClick: (e: any) => {
            e?.domEvent?.stopPropagation();
            handleRename();
          },
        },
      ];

      // Only show "Change Category" when grouped by status
      if (groupBy === IGroupBy.STATUS && statusCategories) {
        const categorySubMenuItems = statusCategories.map(category => ({
          key: `category-${category.id}`,
          label: (
            <div className="flex items-center gap-2">
              <Badge color={category.color_code} />
              <span>{decodeHtmlEntities(category.name)}</span>
            </div>
          ),
          onClick: (info: any) => {
            info?.domEvent?.stopPropagation();
            handleCategoryChange(category.id || '');
          },
        }));

        items.push({
          key: 'changeCategory',
          icon: <ArrowPathIcon className="h-4 w-4" />,
          label: t('changeCategory'),
          children: categorySubMenuItems,
          onTitleClick: (info: any) => {
            info?.domEvent?.stopPropagation();
          },
        } as any);
      }

      // Add delete option
      items.push({
        key: 'delete',
        icon: <TrashIcon className="h-4 w-4" />,
        label: t('delete'),
        onClick: (e: any) => {
          e?.domEvent?.stopPropagation();
          handleDelete();
        },
        danger: true,
      } as any);

      return items;
    }, [
      groupBy,
      handleRename,
      handleCategoryChange,
      handleDelete,
      isOwnerOrAdmin,
      isProjectManager,
      isUnmappedPhase,
      statusCategories,
      t,
    ]);

    // Close dropdown when clicking outside - remove this since we're using Ant Design Dropdown
    // useEffect(() => {
    //   const handleClickOutside = (event: MouseEvent) => {
    //     if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
    //       setShowDropdown(false);
    //     }
    //   };

    //   if (showDropdown) {
    //     document.addEventListener('mousedown', handleClickOutside);
    //   }

    //   return () => {
    //     document.removeEventListener('mousedown', handleClickOutside);
    //   };
    // }, [showDropdown]);

    return (
      <div
        className={`enhanced-kanban-group ${isCollapsed ? 'collapsed' : ''}`}
        style={{
          position: 'relative',
          // When collapsed, make the group much more compact
          minHeight: isCollapsed ? 'auto' : undefined,
        }}
      >
        {/* Background layer - only show when expanded */}
        {!isCollapsed && (
          <div
            className="enhanced-kanban-group-background"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              background: 'var(--wl-column-bg)',
              borderRadius: 8,
              zIndex: 0,
            }}
            onDragOver={e => {
              e.preventDefault();
              onTaskDragOver(e, group.id, null);
            }}
            onDrop={e => {
              e.preventDefault();
              onTaskDrop(e, group.id, null);
            }}
          />
        )}

        {/* Content layer - z-index 1 */}
        <div style={{ position: 'relative', zIndex: 1 }}>
          <div
            className="enhanced-kanban-group-header"
            draggable={true} // Always draggable for group reordering
            onDragStart={handleHeaderDragStart}
            onDragOver={onGroupDragOver}
            onDrop={e => onGroupDrop(e, group.id)}
            onDragEnd={handleHeaderDragEnd}
          >
            <div className="flex items-center justify-between w-full font-semibold rounded-md" style={{ minWidth: 0 }}>
              <div
                className="flex items-center gap-2 cursor-pointer flex-1"
                style={{ minWidth: 0 }}
                onClick={handleHeaderClick}
                onMouseDown={e => {
                  e.stopPropagation();
                }}
              >
                {/* Collapse/Expand Icon */}
                <button
                  type="button"
                  className="w-5 h-5 flex items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors flex-shrink-0"
                  onClick={handleToggleCollapse}
                  title={isCollapsed ? t('expand', { defaultValue: 'Expand' }) : t('collapse', { defaultValue: 'Collapse' })}
                >
                  {isCollapsed ? (
                    <ChevronRightIcon className="w-4 h-4" style={{ color: headerTextColor }} />
                  ) : (
                    <ChevronDownIcon className="w-4 h-4" style={{ color: headerTextColor }} />
                  )}
                </button>

                <span
                  aria-hidden="true"
                  className="wl-dot"
                  style={softColorVars(headerBackgroundColor)}
                />

                {isEditable && !isCollapsed ? (
                  <Input
                    ref={inputRef}
                    value={name}
                    maxLength={50}
                    showCount
                    className="bg-transparent border-none outline-none text-sm font-semibold min-w-[120px] flex-1"
                    style={{
                      marginBottom: 0,
                      color: headerTextColor,
                    }}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    onPressEnter={handlePressEnter}
                    onMouseDown={e => {
                      e.stopPropagation();
                    }}
                    onClick={e => {
                      e.stopPropagation();
                    }}
                  />
                ) : (
                  <Tooltip title={displayName} placement="top">
                    <div
                      className="text-[13px] font-semibold"
                      style={{
                        color: headerTextColor,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                        flex: 1,
                      }}
                      onMouseDown={e => {
                        e.stopPropagation();
                        e.preventDefault();
                      }}
                      onMouseUp={e => {
                        e.stopPropagation();
                      }}
                      onClick={e => {
                        e.stopPropagation();
                      }}
                    >
                      {displayName}
                      <span className="ml-2 text-xs font-normal tabular-nums text-[var(--wl-text-3)]">
                        {group.tasks.length}
                      </span>
                    </div>
                  </Tooltip>
                )}
              </div>

              {/* Only show action buttons when expanded */}
              {!isCollapsed && canCreateTask && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="w-6 h-6 flex items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                    onClick={() => handleOpenCreateCard('top')}
                    aria-label={
                      isSoftwareProject
                        ? t('createIssue', { defaultValue: 'Create work item' })
                        : t('addTask')
                    }
                  >
                    <svg
                      className="w-4 h-4"
                      style={{ color: headerTextColor }}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 4v16m8-8H4"
                      />
                    </svg>
                  </button>

                  {(isOwnerOrAdmin || isProjectManager) && menuItems.length > 0 && (
                    <Dropdown
                      menu={{ items: menuItems }}
                      trigger={['click']}
                      open={dropdownVisible}
                      onOpenChange={setDropdownVisible}
                      placement="bottomRight"
                      overlayStyle={{ zIndex: 1000 }}
                    >
                      <button
                        type="button"
                        className="w-6 h-6 flex items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                        onClick={e => {
                          e.stopPropagation();
                          setDropdownVisible(!dropdownVisible);
                        }}
                      >
                        <EllipsisHorizontalIcon className="w-4 h-4" style={{ color: headerTextColor }} />
                      </button>
                    </Dropdown>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Simple Delete Confirmation */}
          {/* Portal-based confirmation removed, now handled by Modal.confirm */}

          {/* Tasks section - hidden when collapsed */}
          {!isCollapsed && (
            <div className="enhanced-kanban-group-tasks">
              {/* Create card at top */}
              {(showNewCardTop && canCreateTask) && (
                <EnhancedKanbanCreateTaskCard
                  sectionId={group.id}
                  setShowNewCard={setShowNewCardTop}
                  position="top"
                />
              )}

            {/* If group is empty, show example task cards as drop zone */}
            {group.tasks.length === 0 &&
              !showNewCardTop &&
              !showNewCardBottom &&
              hoveredGroupId !== group.id && (
                <div
                  className="empty-drop-zone"
                  style={{ borderRadius: 6 }}
                  onDragOver={e => {
                    e.preventDefault();
                    onTaskDragOver(e, group.id, 0);
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    onTaskDrop(e, group.id, 0);
                  }}
                >
                  <ExampleKanbanCards
                    isDarkMode={themeMode === 'dark'}
                    onClick={() => handleOpenCreateCard('top')}
                  />
                </div>
              )}

              {group.tasks.map((task, idx) => (
                <React.Fragment key={task.id}>
                  {/* Drop indicator before this card */}
                  {hoveredGroupId === group.id && hoveredTaskIdx === idx && (
                    <div
                      onDragOver={e => onTaskDragOver(e, group.id, idx)}
                      onDrop={e => onTaskDrop(e, group.id, idx)}
                    >
                      <div
                        className="w-full h-full bg-red-500"
                        style={{
                          height: 80,
                          background: themeMode === 'dark' ? '#262932' : '#E2EAF4',
                          borderRadius: 6,
                          border: `5px`,
                        }}
                      ></div>
                    </div>
                  )}
                <TaskCard
                  task={task}
                  onTaskDragStart={onTaskDragStart}
                  onTaskDragOver={onTaskDragOver}
                  onTaskDrop={onTaskDrop}
                  groupId={group.id}
                  idx={idx}
                  onDragEnd={onDragEnd}
                  canCreateTask={canCreateTask}
                />
              </React.Fragment>
            ))}
            {/* Drop indicator at the end of the group */}
            {hoveredGroupId === group.id && hoveredTaskIdx === group.tasks.length && (
              <div
                onDragOver={e => onTaskDragOver(e, group.id, group.tasks.length)}
                onDrop={e => onTaskDrop(e, group.id, group.tasks.length)}
              >
                <div
                  className="w-full h-full bg-red-500"
                  style={{
                    height: 80,
                    background: themeMode === 'dark' ? '#262932' : '#E2EAF4',
                    borderRadius: 6,
                    border: `5px`,
                  }}
                ></div>
              </div>
            )}

            {/* Create card at bottom */}
            {(showNewCardBottom && canCreateTask) && (
              <EnhancedKanbanCreateTaskCard
                sectionId={group.id}
                setShowNewCard={setShowNewCardBottom}
                position="bottom"
              />
            )}

            {/* Footer Add Task Button */}
            {!showNewCardTop && !showNewCardBottom && group.tasks.length > 0 && canCreateTask && (
              <button
                type="button"
                className="h-10 w-full rounded-md border-2 border-dashed border-gray-300 dark:border-gray-600 hover:border-gray-400 dark:hover:border-gray-500 transition-colors flex items-center justify-center gap-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300 mt-2"
                onClick={() => handleOpenCreateCard('bottom')}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 4v16m8-8H4"
                  />
                </svg>
                {isSoftwareProject
                  ? t('createIssue', { defaultValue: 'Create work item' })
                  : t('addTask')}
              </button>
            )}
          </div>
          )}
        </div>
      </div>
    );
  }
);

KanbanGroup.displayName = 'KanbanGroup';

export default KanbanGroup;
