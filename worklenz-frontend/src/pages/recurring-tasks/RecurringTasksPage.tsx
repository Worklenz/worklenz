import React from 'react';
import { createPortal } from 'react-dom';
import { Typography, Flex, theme } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import {
  recurringTasksListApiService,
  IRecurringTaskRow,
  IRecurringTaskAssignee,
} from '@/api/tasks/recurring-tasks-list.api.service';
import { RecurringTasksFilters, RecurringTasksFiltersValue } from '@/components/recurring-tasks/RecurringTasksFilters';
import { RecurringTasksTable, RecurringTasksSortField } from '@/components/recurring-tasks/RecurringTasksTable';
import TaskDrawer from '@components/task-drawer/task-drawer';
import { useAuthService } from '@/hooks/useAuth';
import { canUseFeature, hasBusinessFeatureAccess } from '@/utils/subscription-utils';
import { UpgradeOverlayCard, useUpgradeMaskBackground } from '@/components/upgrade/FeatureUpgradePreview';
import { IRecurringMode } from '@/types/tasks/task-recurring-schedule';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { TASK_RECURRING_SCHEDULE_UPDATED_EVENT } from '@/shared/constants';
import { useAppSelector } from '@/hooks/useAppSelector';
import { InlineMember } from '@/types/teamMembers/inlineMember.types';

// Mirrors the backend's formatting in task-recurring-controller.ts (getRecurringTasks)
// so a locally patched row renders identically to one just fetched from the server.
const formatEstTimeString = (totalMinutes: number): string =>
  `${~~(totalMinutes / 60)}h ${totalMinutes % 60}m`;

const mapInlineMembersToAssignees = (
  members: Array<Partial<IRecurringTaskAssignee>>
): IRecurringTaskAssignee[] =>
  members.map(member => ({
    team_member_id: member.team_member_id || '',
    project_member_id: member.project_member_id || '',
    name: member.name || '',
    avatar_url: member.avatar_url || '',
    user_id: member.user_id || '',
    email: member.email || '',
  }));

const { Title } = Typography;

const INITIAL_PAGE_SIZE = 20;

const RecurringTasksPage: React.FC = () => {
  const { t } = useTranslation('recurring-tasks');
  const { token } = theme.useToken();

  const auth = useAuthService();
  const hasBusinessAccess = canUseFeature(auth.getCurrentSession(), 'recurring_tasks', hasBusinessFeatureAccess);
  const maskBackground = useUpgradeMaskBackground();

  const [tasks, setTasks] = React.useState<IRecurringTaskRow[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(INITIAL_PAGE_SIZE);
  const [loading, setLoading] = React.useState(false);
  const [filters, setFilters] = React.useState<RecurringTasksFiltersValue>({});
  const [sortField, setSortField] = React.useState<RecurringTasksSortField | null>(null);
  const [sortOrder, setSortOrder] = React.useState<'asc' | 'desc'>('asc');
  const [selectedPriorityIds, setSelectedPriorityIds] = React.useState<string[]>([]);
  const fetchRequestIdRef = React.useRef(0);
  // Id of a foreground (loading-skeleton) fetch whose replacement rows haven't landed yet.
  const foregroundFetchRequestIdRef = React.useRef<number | null>(null);
  // Socket patches applied locally, ordered by seq, so a GET that started before a
  // patch can't revert the patched row when it resolves.
  const patchSeqRef = React.useRef(0);
  const patchLogRef = React.useRef<Array<{ seq: number; taskId: string; updates: Partial<IRecurringTaskRow> }>>([]);
  const inflightFetchCountRef = React.useRef(0);

  const fetchTasks = React.useCallback(
    async (currentPage: number, currentPageSize: number, options?: { silent?: boolean }) => {
      const requestId = ++fetchRequestIdRef.current;
      if (!hasBusinessAccess) {
        foregroundFetchRequestIdRef.current = null;
        setLoading(false);
        return;
      }
      const startSeq = patchSeqRef.current;
      inflightFetchCountRef.current += 1;
      if (!options?.silent) {
        foregroundFetchRequestIdRef.current = requestId;
        setLoading(true);
      }
      // A silent refresh never touches `loading`, so a pending foreground fetch keeps its skeleton.
      try {
        const res = await recurringTasksListApiService.getRecurringTasks({
          index: currentPage,
          size: currentPageSize,
          project_id: filters.projectIds?.length ? filters.projectIds.join(',') : undefined,
          team_member_id: filters.assigneeIds?.length ? filters.assigneeIds.join(',') : undefined,
          recurring_mode: filters.recurringModes?.length ? filters.recurringModes.join(',') : undefined,
          schedule_type: filters.scheduleTypes?.length ? filters.scheduleTypes.join(',') : undefined,
          priority_id: selectedPriorityIds.length ? selectedPriorityIds.join(',') : undefined,
          field: sortField || undefined,
          order: sortOrder,
        });
        if (requestId === fetchRequestIdRef.current && res.done) {
          // Re-apply socket patches that arrived after this request started.
          const newer = patchLogRef.current.filter(entry => entry.seq > startSeq);
          let rows = res.body.data || [];
          if (newer.length) {
            rows = rows.map(row =>
              newer.reduce(
                (acc, entry) => (entry.taskId === acc.id ? { ...acc, ...entry.updates } : acc),
                row
              )
            );
          }
          setTasks(rows);
          setTotal(res.body.total || 0);
          // Replacement landed: foreground ownership is retired.
          foregroundFetchRequestIdRef.current = null;
        }
      } catch {
        if (
          requestId === fetchRequestIdRef.current &&
          (!options?.silent || foregroundFetchRequestIdRef.current !== null)
        ) {
          setTasks([]);
          setTotal(0);
        }
      } finally {
        inflightFetchCountRef.current -= 1;
        if (inflightFetchCountRef.current === 0) {
          patchLogRef.current = [];
        }
        if (requestId === fetchRequestIdRef.current) {
          foregroundFetchRequestIdRef.current = null;
          setLoading(false);
        }
      }
    },
    [filters, selectedPriorityIds, sortField, sortOrder, hasBusinessAccess]
  );

  React.useEffect(() => {
    setPage(1);
    fetchTasks(1, pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, selectedPriorityIds, sortField, sortOrder, hasBusinessAccess]);

  // The task drawer edits a task's name, assignees, priority, time estimate and
  // recurring schedule through socket events / REST calls that never touch this
  // page's local `tasks` state, so without this the table only shows the new
  // values after a manual refresh. Patch the matching row in place as each
  // socket ack arrives, so the table updates instantly with no refetch/flicker.
  const { socket } = useSocket();

  const patchTask = React.useCallback(
    (taskId: string, updates: Partial<IRecurringTaskRow>) => {
      if (inflightFetchCountRef.current > 0) {
        patchLogRef.current.push({ seq: ++patchSeqRef.current, taskId, updates });
      }
      setTasks(prev => prev.map(task => (task.id === taskId ? { ...task, ...updates } : task)));
    },
    []
  );

  React.useEffect(() => {
    if (!socket) return;

    const handleNameChange = (data: { id?: string; name?: string } | null) => {
      if (!data?.id || data.name === undefined) return;
      patchTask(data.id, { name: data.name });
    };

    const handlePriorityChange = (
      data: {
        id?: string;
        priority_id?: string;
        priority_name?: string;
        color_code?: string;
        color_code_dark?: string;
      } | null
    ) => {
      if (!data?.id) return;
      patchTask(data.id, {
        priority_id: data.priority_id,
        priority_name: data.priority_name,
        priority_color: data.color_code,
        priority_color_dark: data.color_code_dark ?? null,
      });
    };

    const handleEstimationChange = (data: { id?: string; total_minutes?: number } | null) => {
      if (!data?.id || data.total_minutes === undefined) return;
      patchTask(data.id, {
        total_minutes: data.total_minutes,
        est_time_string: formatEstTimeString(data.total_minutes),
      });
    };

    const handleAssigneesChange = (
      data: {
        id?: string;
        assignees?: Array<Partial<IRecurringTaskAssignee>>;
        names?: InlineMember[];
        assignee_names?: InlineMember[];
      } | null
    ) => {
      if (!data?.id) return;
      const members = data.assignees || data.assignee_names || data.names;
      if (!members) return;
      patchTask(data.id, { assignees: mapInlineMembersToAssignees(members) });
    };

    socket.on(SocketEvents.TASK_NAME_CHANGE.toString(), handleNameChange);
    socket.on(SocketEvents.TASK_PRIORITY_CHANGE.toString(), handlePriorityChange);
    socket.on(SocketEvents.TASK_TIME_ESTIMATION_CHANGE.toString(), handleEstimationChange);
    socket.on(SocketEvents.QUICK_ASSIGNEES_UPDATE.toString(), handleAssigneesChange);

    return () => {
      socket.off(SocketEvents.TASK_NAME_CHANGE.toString(), handleNameChange);
      socket.off(SocketEvents.TASK_PRIORITY_CHANGE.toString(), handlePriorityChange);
      socket.off(SocketEvents.TASK_TIME_ESTIMATION_CHANGE.toString(), handleEstimationChange);
      socket.off(SocketEvents.QUICK_ASSIGNEES_UPDATE.toString(), handleAssigneesChange);
    };
  }, [socket, patchTask]);

  // Recurring schedule edits (recur type, interval, days) are saved over plain REST
  // with no socket broadcast, so there's no event to patch from directly. Catch them
  // with a *silent* re-fetch when the drawer closes — it skips the loading flag, so
  // the table swaps in the fresh row without showing the skeleton/refresh state.
  const showTaskDrawer = useAppSelector(state => state.taskDrawerReducer.showTaskDrawer);
  const selectedDrawerTaskId = useAppSelector(state => state.taskDrawerReducer.selectedTaskId);
  const wasShowingDrawerRef = React.useRef(showTaskDrawer);
  const pageRef = React.useRef(page);
  React.useEffect(() => {
    pageRef.current = page;
  }, [page]);
  const pageSizeRef = React.useRef(pageSize);
  React.useEffect(() => {
    pageSizeRef.current = pageSize;
  }, [pageSize]);
  const tasksRef = React.useRef(tasks);
  React.useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  React.useEffect(() => {
    if (
      wasShowingDrawerRef.current &&
      !showTaskDrawer &&
      selectedDrawerTaskId &&
      tasksRef.current.some(task => task.id === selectedDrawerTaskId)
    ) {
      fetchTasks(pageRef.current, pageSizeRef.current, { silent: true });
    }
    wasShowingDrawerRef.current = showTaskDrawer;
  }, [showTaskDrawer, selectedDrawerTaskId, fetchTasks]);

  // Fires when a schedule PUT completes — including after the drawer was closed, in
  // which case the close-triggered refresh may have fetched before the PUT landed.
  const fetchTasksRef = React.useRef(fetchTasks);
  React.useEffect(() => {
    fetchTasksRef.current = fetchTasks;
  }, [fetchTasks]);

  React.useEffect(() => {
    const handleScheduleUpdated = (event: Event) => {
      const { taskId } = (event as CustomEvent<{ taskId?: string }>).detail || {};
      if (!taskId || !tasksRef.current.some(task => task.id === taskId)) return;
      fetchTasksRef.current(pageRef.current, pageSizeRef.current, { silent: true });
    };

    document.addEventListener(TASK_RECURRING_SCHEDULE_UPDATED_EVENT, handleScheduleUpdated);
    return () => {
      document.removeEventListener(TASK_RECURRING_SCHEDULE_UPDATED_EVENT, handleScheduleUpdated);
    };
  }, []);

  const handlePageChange = (newPage: number, newPageSize: number) => {
    setPage(newPage);
    setPageSize(newPageSize);
    fetchTasks(newPage, newPageSize);
  };

  const handleSortChange = (field: RecurringTasksSortField) => {
    setSortOrder(prev => (sortField === field && prev === 'asc' ? 'desc' : 'asc'));
    setSortField(field);
  };

  // Shares state with the top filter bar's Recur Type dropdown so both controls
  // stay in sync rather than tracking the filter separately.
  const handleRecurringModeFilterChange = (values: string[]) => {
    setFilters(prev => ({ ...prev, recurringModes: values as IRecurringMode[] }));
  };

  return (
    <div>
      <Flex vertical style={{ marginBottom: 20 }}>
        <Title level={4} style={{ margin: 0 }}>
          {t('pageTitle', { defaultValue: 'Recurring Tasks' })}
        </Title>
        <Typography.Text type="secondary">
          {t('pageSubtitle', {
            defaultValue: 'Automated repeating tasks across all teams and projects',
          })}
        </Typography.Text>
      </Flex>

      <div style={{ position: 'relative' }}>
        <div
          style={
            !hasBusinessAccess
              ? { filter: 'blur(2px)', pointerEvents: 'none', userSelect: 'none' }
              : undefined
          }
        >
          <div
            style={{
              marginBottom: 16,
              padding: '10px 12px',
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: 8,
              background: token.colorBgContainer,
            }}
          >
            <RecurringTasksFilters value={filters} onChange={setFilters} />
          </div>

          <RecurringTasksTable
            tasks={tasks}
            loading={loading}
            total={total}
            page={page}
            pageSize={pageSize}
            onPageChange={handlePageChange}
            sortField={sortField}
            sortOrder={sortOrder}
            onSortChange={handleSortChange}
            selectedPriorityIds={selectedPriorityIds}
            onPriorityFilterChange={setSelectedPriorityIds}
            selectedRecurringModes={filters.recurringModes || []}
            onRecurringModeFilterChange={handleRecurringModeFilterChange}
          />
        </div>

        {!hasBusinessAccess && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: maskBackground,
              padding: 24,
            }}
          >
            <UpgradeOverlayCard
              title={t('pageTitle', { defaultValue: 'Recurring Tasks' })}
              description={t('upgradeDescription', {
                defaultValue:
                  'Automate repetitive work across your projects. Available on the Business plan.',
              })}
              features={[
                t('upgradeFeature1', { defaultValue: 'Recurring task schedules across all projects' }),
                t('upgradeFeature2', { defaultValue: 'Auto-create tasks or change status on a schedule' }),
                t('upgradeFeature3', { defaultValue: 'Filter by project, assignee, and recurrence' }),
              ]}
            />
          </div>
        )}
      </div>

      {createPortal(<TaskDrawer />, document.body, 'recurring-tasks-task-drawer')}
    </div>
  );
};

export default RecurringTasksPage;
