import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Empty,
  Flex,
  PlayCircleOutlined,
  PlusOutlined,
  Typography,
} from '@/shared/antd-imports';
import { useParams } from 'react-router-dom';
import { useStore } from 'react-redux';

import { useAuthService } from '@/hooks/useAuth';
import useIsProjectManager from '@/hooks/useIsProjectManager';
import { useSprintActions } from '@/hooks/useSprintActions';
import TaskListV2 from '@/components/task-list-v2/TaskListV2';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import {
  setLabels,
  setMembers,
  setPhases,
  setPriorities,
  setStatuses,
} from '@/features/tasks/tasks.slice';
import {
  GroupingType,
  selectCurrentGrouping,
  setCurrentGrouping,
} from '@/features/task-management/grouping.slice';
import {
  fetchTasksV3,
  setArchived,
  setIncludeArchived,
  setSearch,
} from '@/features/task-management/task-management.slice';
import { fetchPhasesByProjectId } from '@/features/projects/singleProject/phase/phases.slice';
import type { RootState } from '@/app/store';
import type { ITaskStatusViewModel } from '@/types/tasks/taskStatusGetResponse.types';
import type { ITaskPhase } from '@/types/tasks/taskPhase.types';

/**
 * Software-project Sprints tab: active sprint plus completed sprint history
 * (including archived done work that stayed on those sprints).
 */
export const ProjectViewSprints = () => {
  const { t } = useTranslation('project-view');
  const dispatch = useAppDispatch();
  const { projectId } = useParams();
  const previousPhasesRef = useRef<string[] | null>(null);
  const previousGroupingRef = useRef<GroupingType | null>(null);
  const phases = useAppSelector(state => state.taskReducer.phases);
  const currentGrouping = useAppSelector(selectCurrentGrouping);
  const error = useAppSelector(state => state.taskManagement.error);
  const { phaseList, loadingPhases } = useAppSelector(state => state.phaseReducer);
  const isGuest = useAppSelector(state => state.projectReducer.project?.is_guest === true);
  const isOwnerOrAdmin = useAuthService().isOwnerOrAdmin();
  const isProjectManager = useIsProjectManager();
  const canManageSprints = (isOwnerOrAdmin || isProjectManager) && !isGuest;
  const { createSprint, startSprint, sprintModalContextHolder } = useSprintActions(projectId);
  const [isCreatingSprint, setIsCreatingSprint] = useState(false);
  const [startingSprintId, setStartingSprintId] = useState<string | null>(null);
  const reduxStore = useStore<RootState>();

  const clearListFilters = () => {
    const { taskReducer } = reduxStore.getState();
    dispatch(setSearch(''));
    dispatch(setArchived(false));
    dispatch(setPriorities([]));
    dispatch(setStatuses([]));
    dispatch(setLabels(taskReducer.labels.map(label => ({ ...label, selected: false }))));
    dispatch(
      setMembers(taskReducer.taskAssignees.map(member => ({ ...member, selected: false })))
    );
  };

  const restoreListFilters = (snapshot: ListFilterSnapshot) => {
    const { taskReducer } = reduxStore.getState();
    dispatch(setSearch(snapshot.search));
    dispatch(setArchived(snapshot.archived));
    dispatch(setPriorities(snapshot.priorities));
    dispatch(setStatuses(snapshot.statuses));
    dispatch(
      setLabels(
        taskReducer.labels.map(label => ({
          ...label,
          selected: !!label.id && snapshot.selectedLabelIds.includes(label.id),
        }))
      )
    );
    dispatch(
      setMembers(
        taskReducer.taskAssignees.map(member => ({
          ...member,
          selected: !!member.id && snapshot.selectedMemberIds.includes(member.id),
        }))
      )
    );
  };

  useEffect(() => {
    previousPhasesRef.current = phases;
    previousGroupingRef.current = currentGrouping;
    const previousFilters = captureListFilters(reduxStore.getState());
    clearListFilters();
    dispatch(setIncludeArchived(true));

    if (projectId) {
      void dispatch(fetchPhasesByProjectId(projectId));
    }

    return () => {
      const restorePhases = previousPhasesRef.current ?? [];
      const restoreGrouping = previousGroupingRef.current;
      dispatch(setIncludeArchived(false));
      dispatch(setPhases(restorePhases));
      if (restoreGrouping) {
        dispatch(setCurrentGrouping(restoreGrouping));
      }
      restoreListFilters(previousFilters);
    };
    // Intentionally run once on mount/unmount for this tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch, projectId]);

  const activeSprint = useMemo(
    () => phaseList.find(phase => phase.sprint_status === 'active' && phase.id) ?? null,
    [phaseList]
  );

  const completedSprints = useMemo(
    () =>
      [...phaseList]
        .filter(phase => phase.sprint_status === 'completed' && phase.id)
        .sort(compareByEndDateDesc),
    [phaseList]
  );

  const nextPlannedSprint = useMemo(
    () =>
      [...phaseList]
        .filter(phase => phase.sprint_status === 'planned' && phase.id)
        .sort(compareByStartDate)[0] ?? null,
    [phaseList]
  );

  // Active first, then completed (newest completed first). Planned sprints stay on Backlog.
  const sprintTabPhaseFilter = useMemo(() => {
    const ids: string[] = [];
    if (activeSprint?.id) ids.push(activeSprint.id);
    completedSprints.forEach(sprint => {
      if (sprint.id) ids.push(sprint.id);
    });
    return ids;
  }, [activeSprint, completedSprints]);

  const hasSprintHistory = sprintTabPhaseFilter.length > 0;

  useEffect(() => {
    if (!sprintTabPhaseFilter.length) return;

    const isGroupedBySprint = currentGrouping === 'phase';
    const isFilterApplied =
      phases.length === sprintTabPhaseFilter.length &&
      sprintTabPhaseFilter.every(id => phases.includes(id));
    if (isGroupedBySprint && isFilterApplied) return;

    if (!isGroupedBySprint) dispatch(setCurrentGrouping('phase'));
    if (!isFilterApplied) dispatch(setPhases(sprintTabPhaseFilter));
    if (projectId) {
      void dispatch(fetchTasksV3(projectId));
    }
  }, [sprintTabPhaseFilter, currentGrouping, dispatch, phases, projectId]);

  const handleCreateSprint = async () => {
    setIsCreatingSprint(true);
    await createSprint();
    setIsCreatingSprint(false);
  };

  const handleStartSprint = async (sprint: ITaskPhase) => {
    if (!sprint.id) return;
    setStartingSprintId(sprint.id);
    await startSprint(sprint.id);
    setStartingSprintId(null);
  };

  if (!projectId) return null;

  const isLoadingPhases = loadingPhases && phaseList.length === 0;

  if (!isLoadingPhases && !hasSprintHistory) {
    return (
      <div className="flex flex-col gap-3">
        {sprintModalContextHolder}
        <Flex vertical align="center" justify="center" style={{ padding: 48 }}>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Flex vertical gap={2} align="center">
                <strong>
                  {t('sprintsNoActiveTitle', { defaultValue: 'No active sprint' })}
                </strong>
                <Typography.Text type="secondary" className="text-xs">
                  {nextPlannedSprint
                    ? t('sprintsNoActiveHintStart', {
                        defaultValue: 'Start {{name}} to track its work here.',
                        name: nextPlannedSprint.name,
                      })
                    : t('sprintsNoActiveHintCreate', {
                        defaultValue: 'Create a sprint and start it to track work here.',
                      })}
                </Typography.Text>
              </Flex>
            }
          >
            {canManageSprints && (
              <Flex gap={8} justify="center" wrap="wrap">
                {nextPlannedSprint ? (
                  <Button
                    type="primary"
                    icon={<PlayCircleOutlined />}
                    loading={startingSprintId === nextPlannedSprint.id}
                    onClick={() => void handleStartSprint(nextPlannedSprint)}
                  >
                    {t('sprintsStartNamed', {
                      defaultValue: 'Start {{name}}',
                      name: nextPlannedSprint.name,
                    })}
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    loading={isCreatingSprint}
                    onClick={() => void handleCreateSprint()}
                  >
                    {t('createSprint', { defaultValue: 'Create sprint' })}
                  </Button>
                )}
              </Flex>
            )}
          </Empty>
        </Flex>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {sprintModalContextHolder}

      {error ? (
        <Flex vertical align="center" justify="center" style={{ padding: 48 }}>
          <Empty
            description={t('sprintsLoadError', {
              defaultValue: 'Could not load sprints. Please try again.',
            })}
          />
        </Flex>
      ) : (
        <TaskListV2 mode="sprint" />
      )}
    </div>
  );
};

const captureListFilters = (state: RootState): ListFilterSnapshot => ({
  search: state.taskManagement.search ?? '',
  archived: state.taskManagement.archived,
  priorities: state.taskReducer.priorities,
  statuses: state.taskReducer.statuses,
  selectedLabelIds: state.taskReducer.labels
    .filter(label => label.selected && label.id)
    .map(label => label.id as string),
  selectedMemberIds: state.taskReducer.taskAssignees
    .filter(member => member.selected && member.id)
    .map(member => member.id as string),
});

const compareByStartDate = (a: ITaskPhase, b: ITaskPhase): number => {
  if (a.start_date && b.start_date) {
    return new Date(a.start_date).valueOf() - new Date(b.start_date).valueOf();
  }
  if (a.start_date) return -1;
  if (b.start_date) return 1;
  return (a.sort_index ?? 0) - (b.sort_index ?? 0);
};

const compareByEndDateDesc = (a: ITaskPhase, b: ITaskPhase): number => {
  if (a.end_date && b.end_date) {
    return new Date(b.end_date).valueOf() - new Date(a.end_date).valueOf();
  }
  if (a.end_date) return -1;
  if (b.end_date) return 1;
  return (b.sort_index ?? 0) - (a.sort_index ?? 0);
};

interface ListFilterSnapshot {
  search: string;
  archived: boolean;
  priorities: string[];
  statuses: ITaskStatusViewModel[];
  selectedLabelIds: string[];
  selectedMemberIds: string[];
}

export default ProjectViewSprints;
