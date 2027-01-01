import React, { useMemo, useCallback, useState, useRef } from 'react';
// @ts-ignore: Heroicons module types
import {
  ChevronRightIcon,
  EllipsisHorizontalIcon,
  PencilIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/outline';
import { Checkbox, Dropdown, Input, Badge, Modal } from '@/shared/antd-imports';
import GroupProgressBar from './GroupProgressBar';
import { useTranslation } from 'react-i18next';
import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import {
  selectSelectedTaskIds,
  selectTask,
  deselectTask,
} from '@/features/task-management/selection.slice';
import {
  selectGroups,
  fetchTasksV3,
  selectAllTasksArray,
} from '@/features/task-management/task-management.slice';
import { selectCurrentGrouping } from '@/features/task-management/grouping.slice';
import { statusApiService } from '@/api/taskAttributes/status/status.api.service';
import { phasesApiService } from '@/api/taskAttributes/phases/phases.api.service';
import { fetchStatuses } from '@/features/taskAttributes/taskStatusSlice';
import { fetchPhasesByProjectId } from '@/features/projects/singleProject/phase/phases.slice';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import { UNASSIGNED_GROUP_ID } from '@/utils/assign-task-to-member';
import { useAuthService } from '@/hooks/useAuth';
import { canUseFeature } from '@/utils/subscription-utils';
import useIsProjectManager from '@/hooks/useIsProjectManager';
import {
  isSprintListChrome,
  useTaskListMode,
} from '@/features/task-management/task-list-mode-context';
import { SprintSectionHeader } from './SprintSectionHeader';
import { ITaskStatusUpdateModel } from '@/types/tasks/task-status-update-model.types';
import { ITaskPhase } from '@/types/tasks/taskPhase.types';
import logger from '@/utils/errorLogger';
import { isLastStatusInCategory } from '@/utils/status-delete-same-category';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_project_board_column_setting_click } from '@/shared/worklenz-analytics-events';
import AvatarGroup from '@/components/AvatarGroup';
import PhaseAssigneeSelector from './PhaseAssigneeSelector';

// ✅ FIX: Max character limit for phase names
const PHASE_NAME_MAX_LENGTH = 50;
const STATUS_NAME_MAX_LENGTH = 50;

interface TaskGroupHeaderProps {
  group: {
    id: string;
    name: string;
    count: number;
    color?: string;
    todo_progress?: number;
    doing_progress?: number;
    done_progress?: number;
    groupType?: string;
  };
  isCollapsed: boolean;
  onToggle: () => void;
  projectId: string;
}

const TaskGroupHeader: React.FC<TaskGroupHeaderProps> = ({
  group,
  isCollapsed,
  onToggle,
  projectId,
}) => {
  const { t } = useTranslation('task-management');
  const dispatch = useAppDispatch();
  const selectedTaskIds = useAppSelector(selectSelectedTaskIds);
  const groups = useAppSelector(selectGroups);
  const allTasks = useAppSelector(selectAllTasksArray);
  const currentGrouping = useAppSelector(selectCurrentGrouping);
  const { statusCategories, status: statusList } = useAppSelector(state => state.taskStatusReducer);
  const themeMode = useAppSelector(state => (state as any).themeReducer?.mode || 'light');
  const isDarkMode = themeMode === 'dark';
  const { trackMixpanelEvent } = useMixpanelTracking();
  const authService = useAuthService();
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();
  const isProjectManager = useIsProjectManager();
  const listMode = useTaskListMode();

  const [dropdownVisible, setDropdownVisible] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [isChangingCategory, setIsChangingCategory] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [isPhaseAssigneeSelectorOpen, setIsPhaseAssigneeSelectorOpen] = useState(false);

  // Refs for buttons
  const assigneeButtonRef = useRef<HTMLDivElement>(null);

  // Get phase data if grouping by phase
  const { phaseList } = useAppSelector(state => state.phaseReducer);
  const { project } = useAppSelector(state => state.projectReducer);
  const isSoftwareProject = isSoftwareProjectType(project?.project_type);
  const phaseAssigneesEnabled = Boolean(project?.phase_assignees_enabled) && canUseFeature(authService.getCurrentSession(), 'phase_assignee');
  const isGuest = project?.is_guest === true;

  const currentPhaseData = useMemo(() => {
    if (currentGrouping !== 'phase') return null;
    const phaseId = group.id.replace('phase-', '');
    return phaseList.find(p => p.id === phaseId);
  }, [currentGrouping, group.id, phaseList]);

  const canManageGroups = (isOwnerOrAdmin || isProjectManager) && !isGuest;

  // ✅ FIX: Trim to 50 chars on init if phase (handles existing long DB values)
  const [editingName, setEditingName] = useState(
    currentGrouping === 'phase'
      ? (group.name || '').slice(0, PHASE_NAME_MAX_LENGTH)
      : group.name
  );

  // The saved color shows on the name pill; the row stays on the list surface.
  const groupColorVars = softColorVars(group.color);
  const headerTextColor = 'var(--wl-text)';

  const currentGroup = useMemo(() => {
    return groups.find(g => g.id === group.id);
  }, [groups, group.id]);

  const tasksInGroup = useMemo(() => {
    return currentGroup?.taskIds || [];
  }, [currentGroup]);

  const groupProgressValues = useMemo(() => {
    if (!currentGroup || !allTasks.length) {
      return { todoProgress: 0, doingProgress: 0, doneProgress: 0 };
    }

    const tasksInCurrentGroup = currentGroup.taskIds
      .map(taskId => allTasks.find(task => task.id === taskId))
      .filter(task => task !== undefined);

    if (tasksInCurrentGroup.length === 0) {
      return { todoProgress: 0, doingProgress: 0, doneProgress: 0 };
    }

    if (currentGrouping === 'status') {
      const progressStats = tasksInCurrentGroup.reduce(
        (acc, task) => {
          const progress = task.progress || 0;
          if (progress === 0) {
            acc.todo += 1;
          } else if (progress === 100) {
            acc.done += 1;
          } else {
            acc.doing += 1;
          }
          return acc;
        },
        { todo: 0, doing: 0, done: 0 }
      );

      const totalTasks = tasksInCurrentGroup.length;

      return {
        todoProgress: totalTasks > 0 ? Math.round((progressStats.todo / totalTasks) * 100) || 0 : 0,
        doingProgress:
          totalTasks > 0 ? Math.round((progressStats.doing / totalTasks) * 100) || 0 : 0,
        doneProgress: totalTasks > 0 ? Math.round((progressStats.done / totalTasks) * 100) || 0 : 0,
      };
    } else {
      const statusCounts = tasksInCurrentGroup.reduce(
        (acc, task) => {
          const statusInfo = statusList.find(s => s.id === task.status);
          const statusName = statusInfo?.name?.toLowerCase() || task.status?.toLowerCase() || '';

          if (
            statusName.includes('todo') ||
            statusName.includes('to do') ||
            statusName.includes('pending') ||
            statusName.includes('open') ||
            statusName.includes('backlog')
          ) {
            acc.todo += 1;
          } else if (
            statusName.includes('doing') ||
            statusName.includes('progress') ||
            statusName.includes('active') ||
            statusName.includes('working') ||
            statusName.includes('development')
          ) {
            acc.doing += 1;
          } else if (
            statusName.includes('done') ||
            statusName.includes('completed') ||
            statusName.includes('finished') ||
            statusName.includes('closed') ||
            statusName.includes('resolved')
          ) {
            acc.done += 1;
          } else {
            acc.doing += 1;
          }
          return acc;
        },
        { todo: 0, doing: 0, done: 0 }
      );

      const totalTasks = tasksInCurrentGroup.length;

      return {
        todoProgress: totalTasks > 0 ? Math.round((statusCounts.todo / totalTasks) * 100) || 0 : 0,
        doingProgress:
          totalTasks > 0 ? Math.round((statusCounts.doing / totalTasks) * 100) || 0 : 0,
        doneProgress: totalTasks > 0 ? Math.round((statusCounts.done / totalTasks) * 100) || 0 : 0,
      };
    }
  }, [currentGroup, allTasks, statusList, currentGrouping]);

  const { isAllSelected, isPartiallySelected } = useMemo(() => {
    if (tasksInGroup.length === 0) {
      return { isAllSelected: false, isPartiallySelected: false };
    }

    const selectedTasksInGroup = tasksInGroup.filter(taskId => selectedTaskIds.includes(taskId));
    const allSelected = selectedTasksInGroup.length === tasksInGroup.length;
    const partiallySelected =
      selectedTasksInGroup.length > 0 && selectedTasksInGroup.length < tasksInGroup.length;

    return { isAllSelected: allSelected, isPartiallySelected: partiallySelected };
  }, [tasksInGroup, selectedTaskIds]);

  const handleSelectAllChange = useCallback(
    (e: any) => {
      e.stopPropagation();
      if (isGuest) return;
      if (isAllSelected) {
        tasksInGroup.forEach(taskId => dispatch(deselectTask(taskId)));
      } else {
        tasksInGroup.forEach(taskId => dispatch(selectTask(taskId)));
      }
    },
    [dispatch, isAllSelected, tasksInGroup, isGuest]
  );

  const handleNameSave = useCallback(async () => {
    if (!editingName.trim() || editingName.trim() === group.name || isRenaming) {
      setIsEditingName(false);
      setEditingName(group.name);
      return;
    }

    setIsRenaming(true);
    try {
      if (currentGrouping === 'status') {
        const statusId = group.id.replace('status-', '');
        const currentStatus = statusList.find(s => s.id === statusId) as any;

        if (!currentStatus || !currentStatus.category_id) {
          logger.error('Cannot rename status: missing category_id', {
            statusId,
            projectId,
            hasStatus: !!currentStatus,
            hasCategoryId: !!currentStatus?.category_id,
          });
          setIsEditingName(false);
          setEditingName(group.name);
          return;
        }

        const body: ITaskStatusUpdateModel = {
          name: editingName.trim(),
          project_id: projectId,
          category_id: currentStatus.category_id,
        };

        await statusApiService.updateNameOfStatus(statusId, body, projectId);
        trackMixpanelEvent(evt_project_board_column_setting_click, { Rename: 'Status' });
        dispatch(fetchStatuses(projectId));
      } else if (currentGrouping === 'phase') {
        const phaseId = group.id.replace('phase-', '');
        const body = { id: phaseId, name: editingName.trim() };

        await phasesApiService.updateNameOfPhase(phaseId, body as ITaskPhase, projectId);
        trackMixpanelEvent(evt_project_board_column_setting_click, { Rename: 'Phase' });
        dispatch(fetchPhasesByProjectId(projectId));
      }

      dispatch(fetchTasksV3(projectId));
    } catch (error) {
      logger.error('Error renaming group:', error);
      setEditingName(group.name);
    } finally {
      setIsEditingName(false);
      setIsRenaming(false);
    }
  }, [
    editingName,
    group.name,
    group.id,
    currentGrouping,
    projectId,
    dispatch,
    trackMixpanelEvent,
    isRenaming,
    statusList,
  ]);

  const isUnmappedPhaseForClick =
    currentGrouping === 'phase' && (group.id === 'Unmapped' || group.name === 'Unmapped');
  // Assignee groups are people, not editable attributes.
  const isAssigneeGrouping = currentGrouping === 'assignee';

  const handleNameClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!canManageGroups) return;
      if (isUnmappedPhaseForClick || isAssigneeGrouping) return;
      setIsEditingName(true);
      // ✅ FIX: Trim to 50 chars when starting to edit
      setEditingName(
        currentGrouping === 'phase'
          ? (group.name || '').slice(0, PHASE_NAME_MAX_LENGTH)
          : group.name
      );
    },
    [group.name, canManageGroups, isUnmappedPhaseForClick, isAssigneeGrouping, currentGrouping]
  );

  const handleNameKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        handleNameSave();
      } else if (e.key === 'Escape') {
        setIsEditingName(false);
        setEditingName(group.name);
      }
      e.stopPropagation();
    },
    [group.name, handleNameSave]
  );

  const handleNameBlur = useCallback(() => {
    handleNameSave();
  }, [handleNameSave]);

  const handleRenameGroup = useCallback(() => {
    setDropdownVisible(false);
    setIsEditingName(true);
    // ✅ FIX: Trim to 50 chars when starting to edit from dropdown
    setEditingName(
      currentGrouping === 'phase'
        ? (group.name || '').slice(0, PHASE_NAME_MAX_LENGTH)
        : group.name
    );
  }, [group.name, currentGrouping]);

  const handleCategoryChange = useCallback(
    async (categoryId: string) => {
      if (isChangingCategory) return;
      const statusId = group.id.replace('status-', '');
      const currentStatus = statusList.find(s => s.id === statusId);
      const currentCategoryId = currentStatus?.category_id;
      if (
        currentCategoryId &&
        categoryId !== currentCategoryId &&
        isLastStatusInCategory(statusList, statusId, currentCategoryId)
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
        await statusApiService.updateStatusCategory(statusId, categoryId, projectId);
        trackMixpanelEvent(evt_project_board_column_setting_click, { 'Change category': 'Status' });
        dispatch(fetchStatuses(projectId));
        dispatch(fetchTasksV3(projectId));
      } catch (error) {
        logger.error('Error changing category:', error);
      } finally {
        setIsChangingCategory(false);
      }
    },
    [
      group.id,
      projectId,
      dispatch,
      trackMixpanelEvent,
      isChangingCategory,
      statusList,
      statusCategories,
      t,
    ]
  );

  const isUnmappedPhase = useMemo(() => {
    return currentGrouping === 'phase' && (group.id === 'Unmapped' || group.name === 'Unmapped');
  }, [currentGrouping, group.id, group.name]);

  const groupDisplayName = (() => {
    if (isUnmappedPhase && isSoftwareProject) {
      return t('backlogGroupName', { defaultValue: 'Backlog' });
    }
    if (isAssigneeGrouping && group.id === UNASSIGNED_GROUP_ID) {
      return t('unassignedGroupName', { defaultValue: 'Unassigned' });
    }
    return group.name;
  })();

  const menuItems = useMemo(() => {
    if (!canManageGroups) return [];
    if (isUnmappedPhase) return [];

    const items = [
      {
        key: 'rename',
        icon: <PencilIcon className="h-4 w-4" />,
        label:
          currentGrouping === 'status'
            ? t('renameStatus')
            : currentGrouping === 'phase'
              ? t('renamePhase')
              : t('renameGroup'),
        onClick: (e: any) => {
          e?.domEvent?.stopPropagation();
          handleRenameGroup();
        },
      },
    ];

    if (currentGrouping === 'status') {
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

    return items;
  }, [
    currentGrouping,
    handleRenameGroup,
    handleCategoryChange,
    canManageGroups,
    isUnmappedPhase,
    statusCategories,
    t,
  ]);

  const phaseAssigneeControl =
    currentGrouping === 'phase' && currentPhaseData && phaseAssigneesEnabled ? (
      <div ref={assigneeButtonRef} className="flex items-center ml-2">
        {currentPhaseData.default_assignee_id ? (
          // When assignee exists: show avatar, clicking opens dropdown
          <button
            className="flex items-center hover:opacity-80 transition-opacity focus:outline-none cursor-pointer"
            onClick={e => {
              e.preventDefault();
              e.stopPropagation();
              setIsPhaseAssigneeSelectorOpen(true);
            }}
            title="Manage phase assignee"
          >
            <div style={{ pointerEvents: 'none' }}>
              <AvatarGroup
                members={[
                  {
                    id: currentPhaseData.default_assignee_id,
                    name: currentPhaseData.default_assignee_name || '',
                    avatar_url: currentPhaseData.default_assignee_avatar_url || undefined,
                  },
                ]}
                maxCount={3}
                size={24}
                isDarkMode={false}
              />
            </div>
          </button>
        ) : (
          // When no assignee: show plus button
          <button
            className="flex items-center justify-center rounded-full hover:opacity-80 transition-opacity focus:outline-none"
            style={{ width: '28px', height: '28px' }}
            onClick={e => {
              e.preventDefault();
              e.stopPropagation();
              setIsPhaseAssigneeSelectorOpen(true);
            }}
            title="Manage phase assignee"
          >
            <div
              className="text-xs font-semibold rounded-full flex items-center justify-center cursor-pointer transition-all hover:scale-110"
              style={{
                width: '28px',
                height: '28px',
                backgroundColor: 'var(--wl-active)',
                color: headerTextColor,
              }}
            >
              +
            </div>
          </button>
        )}
      </div>
    ) : null;

  const phaseAssigneeSelector =
    currentGrouping === 'phase' &&
    currentPhaseData &&
    phaseAssigneesEnabled &&
    isPhaseAssigneeSelectorOpen ? (
      <PhaseAssigneeSelector
        phase={currentPhaseData}
        projectId={projectId}
        isDarkMode={isDarkMode}
        isOpen={isPhaseAssigneeSelectorOpen}
        onClose={() => setIsPhaseAssigneeSelectorOpen(false)}
        triggerRef={assigneeButtonRef}
      />
    ) : null;

  // Backlog hides completed sprints; the Sprints tab shows completed history.
  const isSprintPlanningSection =
    isSprintListChrome(listMode) &&
    isSoftwareProject &&
    currentGrouping === 'phase' &&
    (isUnmappedPhase ||
      !!currentPhaseData &&
      (listMode === 'sprint' || currentPhaseData.sprint_status !== 'completed'));

  if (isSprintPlanningSection) {
    return (
      <>
        <SprintSectionHeader
          sprint={isUnmappedPhase ? null : currentPhaseData ?? null}
          taskIds={tasksInGroup}
          isCollapsed={isCollapsed}
          onToggle={onToggle}
          projectId={projectId}
          canManage={canManageGroups}
          showLifecycleActions={listMode !== 'sprint'}
          extraControls={listMode === 'sprint' ? undefined : phaseAssigneeControl}
          trackEvent={trackMixpanelEvent}
        />
        {listMode !== 'sprint' ? phaseAssigneeSelector : null}
      </>
    );
  }

  return (
    <div className="relative flex items-center" style={{ width: '100%', minWidth: 'max-content' }}>
      <div
        className="inline-flex w-max items-center px-1 cursor-pointer pr-2"
        style={{
          backgroundColor: 'var(--tl-group-header-bg)',
          color: headerTextColor,
          position: 'sticky',
          left: 0,
          zIndex: 25,
          height: '36px',
          minHeight: '36px',
          maxHeight: '36px',
        }}
        onClick={onToggle}
      >
        {/* Chevron button */}
        <div style={{ width: '20px' }} className="flex items-center justify-center">
          <button
            className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors duration-150"
            style={{ backgroundColor: 'transparent', color: headerTextColor }}
            onClick={e => {
              e.stopPropagation();
              onToggle();
            }}
          >
            <div
              className="transition-transform duration-300 ease-out"
              style={{
                transform: isCollapsed ? 'rotate(0deg)' : 'rotate(90deg)',
                transformOrigin: 'center',
              }}
            >
              <ChevronRightIcon className="h-3.5 w-3.5" style={{ color: 'var(--wl-text-3)' }} />
            </div>
          </button>
        </div>

        {/* Select All Checkbox */}
        <div style={{ width: '28px' }} className="flex items-center justify-center">
          <Checkbox
            checked={isAllSelected}
            indeterminate={isPartiallySelected}
            disabled={isGuest}
            onChange={handleSelectAllChange}
            onClick={e => e.stopPropagation()}
            style={{ color: headerTextColor }}
          />
        </div>

        {/* Group name and count */}
        <div className="flex items-center flex-1 ml-1">
          <div className="flex items-center">
            {isEditingName ? (
              <div onClick={e => e.stopPropagation()}>
                <Input
                  value={editingName}
                  onChange={e => {
                    const value = e.target.value;

                    if (
                      (currentGrouping === 'phase' && value.length > PHASE_NAME_MAX_LENGTH) ||
                      (currentGrouping === 'status' && value.length > STATUS_NAME_MAX_LENGTH)
                    ) {
                      return;
                    }

                    setEditingName(value);
                  }}
                  onKeyDown={handleNameKeyDown}
                  onBlur={handleNameBlur}
                  autoFocus
                  size="small"
                  className="text-sm font-semibold"
                  maxLength={
                    currentGrouping === 'phase'
                      ? PHASE_NAME_MAX_LENGTH
                      : currentGrouping === 'status'
                        ? STATUS_NAME_MAX_LENGTH
                        : undefined
                  }
                  style={{
                    width: 'auto',
                    minWidth: '150px',
                    backgroundColor: 'transparent',
                    color: headerTextColor,
                    border: '1px solid var(--wl-border)',
                  }}
                  suffix={
                    currentGrouping === 'phase' || currentGrouping === 'status' ? (
                      <span
                        style={{
                          fontSize: '11px',
                          color:
                            editingName.length >=
                              (currentGrouping === 'phase'
                                ? PHASE_NAME_MAX_LENGTH
                                : STATUS_NAME_MAX_LENGTH)
                              ? '#e5484d'
                              : headerTextColor,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {editingName.length}/
                        {currentGrouping === 'phase'
                          ? PHASE_NAME_MAX_LENGTH
                          : STATUS_NAME_MAX_LENGTH}
                      </span>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <span
                className={`${SOFT_COLOR_CLASS} inline-flex items-center gap-1.5 h-6 px-2 rounded-md text-xs font-semibold ${isUnmappedPhase || isAssigneeGrouping ? '' : 'cursor-pointer hover:underline'}`}
                style={groupColorVars}
                onClick={handleNameClick}
              >
                <span aria-hidden="true" className="wl-dot" />
                {groupDisplayName}
              </span>
            )}
            <span className="ml-2 text-xs tabular-nums" style={{ color: 'var(--wl-text-3)' }}>
              {group.count}
            </span>
            {isSoftwareProject && currentGrouping === 'phase' && currentPhaseData?.sprint_status && (
              <span
                className="ml-2 text-[11px] font-semibold uppercase tracking-wide opacity-80"
                style={{ color: headerTextColor }}
              >
                {currentPhaseData.sprint_status === 'active'
                  ? t('sprintStatusActive', { defaultValue: 'Active' })
                  : currentPhaseData.sprint_status === 'completed'
                    ? t('sprintStatusCompleted', { defaultValue: 'Completed' })
                    : t('sprintStatusPlanned', { defaultValue: 'Planned' })}
              </span>
            )}
          </div>
        </div>

        {phaseAssigneeControl}

        {/* Three-dot menu */}
        {menuItems.length > 0 && (currentGrouping === 'status' || currentGrouping === 'phase') && (
          <div className="flex items-center ml-2">
            <Dropdown
              menu={{ items: menuItems }}
              trigger={['click']}
              open={dropdownVisible}
              onOpenChange={setDropdownVisible}
              placement="bottomRight"
              overlayStyle={{ zIndex: 1000 }}
            >
              <button
                className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors duration-150"
                style={{ color: headerTextColor }}
                onClick={e => {
                  e.stopPropagation();
                  setDropdownVisible(!dropdownVisible);
                }}
              >
                <EllipsisHorizontalIcon className="h-4 w-4" />
              </button>
            </Dropdown>
          </div>
        )}
      </div>

      {/* Progress Bar */}
      {(currentGrouping === 'priority' || currentGrouping === 'phase') &&
        !(
          groupProgressValues.todoProgress === 0 &&
          groupProgressValues.doingProgress === 0 &&
          groupProgressValues.doneProgress === 0
        ) && (
          <div
            className="flex items-center bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-md shadow-sm px-3 py-1.5 ml-auto"
            style={{
              position: 'sticky',
              right: '16px',
              zIndex: 35,
              minWidth: '160px',
              height: '30px',
            }}
          >
            <GroupProgressBar
              todoProgress={groupProgressValues.todoProgress}
              doingProgress={groupProgressValues.doingProgress}
              doneProgress={groupProgressValues.doneProgress}
              groupType={group.groupType || currentGrouping || ''}
            />
          </div>
        )}

      {phaseAssigneeSelector}
    </div>
  );
};

export default TaskGroupHeader;
