import { memo, useCallback, useEffect, useMemo, useRef, Suspense } from 'react';
import {
  Table,
  TableColumnsType,
  Tag,
  Typography,
  Flex,
  Badge,
  Tooltip,
  Empty,
  Spin,
  theme,
} from '@/shared/antd-imports';
import { DoubleRightOutlined } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { IProjectTask } from '@/types/project/projectTasksViewModel.types';
import { colors } from '@/styles/colors';
import dayjs from 'dayjs';
import React from 'react';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { getContrastColor, toSolidTagColor } from '@/utils/colorUtils';
import { themeWiseColor } from '@/utils/themeWiseColor';
import CustomTableTitle from '@/components/CustomTableTitle';
import AssigneeSelector from '@/components/AssigneeSelector';
import AvatarGroup from '@/components/AvatarGroup';
import {
  setIndex,
  setPageSize,
  setSort,
  fetchAllTasks,
  setSelectedProjects,
  setSelectedStatuses,
  setSelectedPriorities,
  setSelectedAssignees,
  updateTaskAssignees,
  updateTaskName,
  updateTaskStatus,
  updateTaskPriority,
} from '@/features/reporting/allTasksReports/all-tasks-reports-slice';
import {
  setShowTaskDrawer,
  fetchTask,
  setSelectedTaskId,
} from '@/features/task-drawer/task-drawer.slice';
import { setProjectId } from '@/features/project/project.slice';
import { fetchPhasesByProjectId } from '@/features/projects/singleProject/phase/phases.slice';
import { useAllTasksReportsFilterOptions } from '../../hooks/useAllTasksReportsFilterOptions';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { ITaskListStatusChangeResponse } from '@/types/tasks/task-list-status.types';
import { ITaskListPriorityChangeResponse } from '@/types/tasks/task-list-priority.types';
import './all-tasks-reports-table.css';
import TablePagination from '@/components/TablePagination';

const TaskDrawer = React.lazy(() => import('@components/task-drawer/task-drawer'));

const AllTasksReportsTable = () => {
  const { token } = theme.useToken();
  const { t } = useTranslation('reporting-all-tasks');
  const dispatch = useAppDispatch();
  const { socket } = useSocket();
  const reportRefreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    tasksList,
    groupedTasks,
    total,
    isLoading,
    index,
    pageSize,
    visibleColumns,
    selectedProjects,
    selectedStatuses,
    selectedPriorities,
    selectedAssignees,
  } = useAppSelector(state => state.allTasksReportsReducer);

  const reportTaskIds = useMemo(
    () =>
      new Set(
        [...tasksList, ...groupedTasks.flatMap(group => group.tasks)]
          .map(task => task.id)
          .filter((id): id is string => Boolean(id))
      ),
    [tasksList, groupedTasks]
  );
  const reportTaskIdsRef = useRef(reportTaskIds);

  const isDarkMode = useAppSelector(state => state.themeReducer.mode === 'dark');

  const { selectedTaskId, showTaskDrawer } = useAppSelector(
    state => state.taskDrawerReducer
  );

  // Get filter options for columns
  const filterOptions = useAllTasksReportsFilterOptions();

  useEffect(() => {
    reportTaskIdsRef.current = reportTaskIds;
  }, [reportTaskIds]);

  // Refresh only when the changed task, or its parent, is visible in this report.
  useEffect(() => {
    if (!socket) return;

    const handleTaskReportUpdate = (data: {
      id?: string;
      task_id?: string;
      parent_task_id?: string;
      parent_task?: string | null;
    } | null) => {
      if (!data) return;
      const taskId = data.task_id || data.id;
      const parentTaskId = data.parent_task_id || data.parent_task;
      if (
        (taskId && reportTaskIdsRef.current.has(taskId)) ||
        (parentTaskId && reportTaskIdsRef.current.has(parentTaskId)) ||
        (showTaskDrawer && taskId === selectedTaskId)
      ) {
        if (reportRefreshTimeoutRef.current) {
          clearTimeout(reportRefreshTimeoutRef.current);
        }
        reportRefreshTimeoutRef.current = setTimeout(() => {
          reportRefreshTimeoutRef.current = null;
          dispatch(fetchAllTasks());
        }, 150);
      }
    };

    const handleStatusChange = (data: ITaskListStatusChangeResponse) => {
      if (!data?.id) return;
      dispatch(
        updateTaskStatus({
          id: data.id,
          status_id: data.status_id,
          status_name: data.status_name,
          color_code: data.color_code,
          color_code_dark: data.color_code_dark,
          complete_ratio: data.complete_ratio,
          completed_at: data.completed_at,
          statusCategory: data.statusCategory,
        })
      );
      handleTaskReportUpdate(data);
    };

    const handlePriorityChange = (data: ITaskListPriorityChangeResponse) => {
      if (!data?.id) return;
      dispatch(
        updateTaskPriority({
          id: data.id,
          priority_id: data.priority_id,
          priority_name: data.priority_name,
          color_code: data.color_code,
          color_code_dark: data.color_code_dark,
          priority_value: data.priority_value,
        })
      );
      handleTaskReportUpdate(data);
    };

    const handleTaskNameChange = (data: {
      id?: string;
      name?: string;
      parent_task?: string | null;
    } | null) => {
      if (!data?.id || typeof data.name !== 'string') return;
      dispatch(updateTaskName({ id: data.id, name: data.name }));
      handleTaskReportUpdate(data);
    };

    const taskReportUpdateEvents = [
      SocketEvents.TASK_LABELS_CHANGE,
      SocketEvents.TASK_START_DATE_CHANGE,
      SocketEvents.TASK_END_DATE_CHANGE,
      SocketEvents.TASK_TIME_ESTIMATION_CHANGE,
      SocketEvents.TASK_TIME_LOG_UPDATED,
      SocketEvents.QUICK_TASK,
      SocketEvents.QUICK_ASSIGNEES_UPDATE,
    ];

    socket.on(SocketEvents.TASK_STATUS_CHANGE.toString(), handleStatusChange);
    socket.on(SocketEvents.TASK_PRIORITY_CHANGE.toString(), handlePriorityChange);
    socket.on(SocketEvents.TASK_NAME_CHANGE.toString(), handleTaskNameChange);
    taskReportUpdateEvents.forEach(event => {
      socket.on(event.toString(), handleTaskReportUpdate);
    });

    return () => {
      socket.off(SocketEvents.TASK_STATUS_CHANGE.toString(), handleStatusChange);
      socket.off(SocketEvents.TASK_PRIORITY_CHANGE.toString(), handlePriorityChange);
      socket.off(SocketEvents.TASK_NAME_CHANGE.toString(), handleTaskNameChange);
      taskReportUpdateEvents.forEach(event => {
        socket.off(event.toString(), handleTaskReportUpdate);
      });
      if (reportRefreshTimeoutRef.current) {
        clearTimeout(reportRefreshTimeoutRef.current);
        reportRefreshTimeoutRef.current = null;
      }
    };
  }, [socket, dispatch, selectedTaskId, showTaskDrawer]);

  const handleTaskClick = useCallback(
    (task: IProjectTask) => {
      if (!task.id || !task.project_id) return;
      dispatch(setSelectedTaskId(task.id));
      dispatch(setProjectId(task.project_id));
      dispatch(fetchPhasesByProjectId(task.project_id));
      dispatch(fetchTask({ taskId: task.id, projectId: task.project_id }));
      dispatch(setShowTaskDrawer(true));
    },
    [dispatch]
  );
  /**
   * Helper function to check if two arrays are equal
   */
  const arraysEqual = (a: string[], b: string[]): boolean => {
    if (a.length !== b.length) return false;
    return a.every((val, idx) => val === b[idx]);
  };

  const handleTableChange = (_pagination: unknown, filters: Record<string, unknown>, sorter: any) => {
    let hasFilterChanges = false;

    // Handle column filters
    if (filters) {
      // Project filter
      if (filters.project !== undefined) {
        const projectIds = (filters.project as string[] || []).map(String);
        if (!arraysEqual(projectIds, selectedProjects)) {
          dispatch(setSelectedProjects(projectIds));
          hasFilterChanges = true;
        }
      }

      // Status filter
      if (filters.status !== undefined) {
        const statusKeys = (filters.status as string[] || []).map(String);
        if (!arraysEqual(statusKeys, selectedStatuses)) {
          dispatch(setSelectedStatuses(statusKeys));
          hasFilterChanges = true;
        }
      }

      // Priority filter
      if (filters.priority !== undefined) {
        const priorityIds = (filters.priority as string[] || []).map(String);
        if (!arraysEqual(priorityIds, selectedPriorities)) {
          dispatch(setSelectedPriorities(priorityIds));
          hasFilterChanges = true;
        }
      }

      // Assignees filter
      if (filters.assignees !== undefined) {
        const assigneeIds = (filters.assignees as string[] || []).map(String);
        if (!arraysEqual(assigneeIds, selectedAssignees)) {
          dispatch(setSelectedAssignees(assigneeIds));
          hasFilterChanges = true;
        }
      }
    }

    // Handle sorting
    let hasSortChanges = false;
    if (sorter.field && sorter.order) {
      dispatch(
        setSort({
          field: sorter.field,
          order: sorter.order === 'ascend' ? 'asc' : 'desc',
        })
      );
      hasSortChanges = true;
    }

    // Fetch data if filters or sort changed
    if (hasFilterChanges || hasSortChanges) {
      dispatch(fetchAllTasks());
    }
  };


  const allColumns: TableColumnsType<IProjectTask> = useMemo(
    () => [
      {
        key: 'taskName',
        dataIndex: 'name',
        title: <CustomTableTitle title={t('taskNameColumn', { defaultValue: 'Task' })} />,
        fixed: 'left' as const,
        width: 200,
        ellipsis: true,
        sorter: true,
        render: (_, record) => (
          <Flex
            align="center"
            gap={4}
            className="task-name-cell"
            onClick={() => handleTaskClick(record)}
          >
            {Number(record.sub_tasks_count) > 0 && (
              <DoubleRightOutlined style={{ fontSize: 10, flexShrink: 0 }} />
            )}
            <Typography.Text ellipsis={{ tooltip: decodeHtmlEntities(record.name) }} style={{ maxWidth: 160 }}>
              {decodeHtmlEntities(record.name)}
            </Typography.Text>
          </Flex>
        ),
      },
      {
        key: 'taskKey',
        dataIndex: 'task_key',
        title: <CustomTableTitle title={t('taskKeyColumn', { defaultValue: 'Key' })} />,
        width: 90,
        render: value => (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {value || '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'project',
        dataIndex: 'project_name',
        title: <CustomTableTitle title={t('projectColumn', { defaultValue: 'Project' })} />,
        width: 140,
        ellipsis: true,
        sorter: true,
        filters: filterOptions.project,
        filteredValue: selectedProjects,
        filterMultiple: true,
        filterSearch: true,
        filterDropdownProps: {
          placement: 'bottomLeft' as const,
        },
        render: (_, record) => (
          <Flex align="center" gap={6}>
            <Badge color={record.color_code || '#1890ff'} />
            <Typography.Text ellipsis={{ tooltip: decodeHtmlEntities(record.project_name) }} style={{ maxWidth: 110 }}>
              {decodeHtmlEntities(record.project_name) || '-'}
            </Typography.Text>
          </Flex>
        ),
      },
      {
        key: 'status',
        dataIndex: 'status_name',
        title: <CustomTableTitle title={t('statusColumn', { defaultValue: 'Status' })} />,
        width: 100,
        sorter: true,
        filters: filterOptions.status,
        filteredValue: selectedStatuses,
        filterMultiple: true,
        render: (_, record) => {
          const statusColor = toSolidTagColor(
            themeWiseColor(
              record.status_color || '',
              record.status_color_dark || record.status_color || '',
              isDarkMode ? 'dark' : 'light'
            )
          );
          return (
            <Tag
              key={`${record.id}-status-${record.status_id}-${statusColor}`}
              style={{ color: statusColor ? getContrastColor(statusColor) : undefined, borderRadius: 48, fontSize: 11, margin: 0 }}
              color={statusColor}
            >
              {record.status_name || '-'}
            </Tag>
          );
        },
      },
      {
        key: 'priority',
        dataIndex: 'priority_name',
        title: <CustomTableTitle title={t('priorityColumn', { defaultValue: 'Priority' })} />,
        width: 90,
        sorter: true,
        filters: filterOptions.priority,
        filteredValue: selectedPriorities,
        filterMultiple: true,
        render: (_, record) => {
          if (!record.priority_name) {
            return <Typography.Text type="secondary">-</Typography.Text>;
          }
          const priorityColor = toSolidTagColor(
            themeWiseColor(
              record.priority_color || '',
              record.priority_color_dark || record.priority_color || '',
              isDarkMode ? 'dark' : 'light'
            )
          );
          return (
            <Tag
              key={`${record.id}-priority-${record.priority_id}-${priorityColor}`}
              style={{ color: priorityColor ? getContrastColor(priorityColor) : undefined, borderRadius: 48, fontSize: 11, margin: 0 }}
              color={priorityColor}
            >
              {record.priority_name}
            </Tag>
          );
        },
      },
      {
        key: 'assignees',
        dataIndex: 'names',
        title: <CustomTableTitle title={t('assigneesColumn', { defaultValue: 'Assignees' })} />,
        width: 100,
        filters: filterOptions.assignees,
        filteredValue: selectedAssignees,
        filterMultiple: true,
        filterSearch: true,
        render: (_, record) => {
          const assignees = record.names || [];
          // AssigneeSelector determines which members are pre-checked from
          // `task.assignees[].team_member_id`. The initial REST fetch for
          // this report only returns `.names` (reporting-all-tasks-controller.ts),
          // never `.assignees`, so derive it from `.names` as a fallback.
          // Once an assign/unassign happens, `updateTaskAssignees` populates
          // the real `.assignees` from the socket ack's full, untruncated
          // getAssignees() result — prefer that over `.names`, since the
          // ack's `.names` is capped to 4 entries plus a synthetic "+N"
          // placeholder by createTagList() (on-quick-assign-or-remove.ts)
          // and would otherwise make the 5th+ assignee wrongly show as
          // unchecked (and un-removable) in the picker.
          const task: IProjectTask = {
            ...record,
            assignees:
              record.assignees ??
              assignees.map(member => {
                const raw = member as unknown as { id?: string; team_member_id?: string };
                const memberId = raw.team_member_id || raw.id || '';
                return {
                  id: memberId,
                  team_member_id: memberId,
                  project_member_id: '',
                  name: member.name,
                };
              }),
          };
          const handleAssigneesChanged = (data: unknown) => {
            const ack = data as { id?: string; assignees?: IProjectTask['assignees']; names?: IProjectTask['names'] } | null;
            if (!ack?.id) return;
            dispatch(updateTaskAssignees({ id: ack.id, assignees: ack.assignees, names: ack.names }));
          };
          if (!assignees.length) {
            return (
              <AssigneeSelector
                task={task}
                groupId={null}
                isDarkMode={isDarkMode}
                projectIdOverride={record.project_id}
                onAssigneesChanged={handleAssigneesChanged}
              />
            );
          }
          return (
            <AssigneeSelector
              task={task}
              groupId={null}
              isDarkMode={isDarkMode}
              projectIdOverride={record.project_id}
              onAssigneesChanged={handleAssigneesChanged}
              triggerElement={
                <AvatarGroup
                  members={assignees}
                  maxCount={3}
                  isDarkMode={isDarkMode}
                  size={24}
                />
              }
            />
          );
        },
      },
      {
        key: 'startDate',
        dataIndex: 'start_date',
        title: <CustomTableTitle title={t('startDateColumn', { defaultValue: 'Start Date' })} />,
        width: 95,
        sorter: true,
        render: value => (
          <Typography.Text style={{ fontSize: 12 }}>
            {value ? dayjs(value).format('MMM DD') : '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'dueDate',
        dataIndex: 'end_date',
        title: <CustomTableTitle title={t('dueDateColumn', { defaultValue: 'Due Date' })} />,
        width: 95,
        sorter: true,
        render: (value, record) => (
          <Typography.Text type={record.is_overdue ? 'danger' : undefined} style={{ fontSize: 12 }}>
            {value ? dayjs(value).format('MMM DD') : '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'createdDate',
        dataIndex: 'created_at',
        title: <CustomTableTitle title={t('createdDateColumn', { defaultValue: 'Created' })} />,
        width: 95,
        sorter: true,
        render: value => (
          <Typography.Text style={{ fontSize: 12 }}>
            {value ? dayjs(value).format('MMM DD') : '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'completedDate',
        dataIndex: 'completed_at',
        title: <CustomTableTitle title={t('completedDateColumn', { defaultValue: 'Completed' })} />,
        width: 95,
        sorter: true,
        render: value => (
          <Typography.Text style={{ fontSize: 12 }}>
            {value ? dayjs(value).format('MMM DD') : '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'lastUpdated',
        dataIndex: 'updated_at',
        title: (
          <CustomTableTitle title={t('lastUpdatedColumn', { defaultValue: 'Last Updated' })} />
        ),
        width: 95,
        sorter: true,
        render: value => (
          <Typography.Text style={{ fontSize: 12 }}>
            {value ? dayjs(value).format('MMM DD') : '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'daysOverdue',
        dataIndex: 'overdue_days',
        title: (
          <CustomTableTitle title={t('daysOverdueColumn', { defaultValue: 'Days Overdue' })} />
        ),
        width: 70,
        align: 'center' as const,
        sorter: true,
        render: value => (
          <Typography.Text
            type={value && Number(value) > 0 ? 'danger' : undefined}
            style={{ fontSize: 12 }}
          >
            {value || '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'estimatedTime',
        dataIndex: 'total_time_string',
        title: <CustomTableTitle title={t('estimatedTimeColumn', { defaultValue: 'Estimated' })} />,
        width: 80,
        align: 'center' as const,
        render: value => <Typography.Text style={{ fontSize: 12 }}>{value || '-'}</Typography.Text>,
      },
      {
        key: 'loggedTime',
        dataIndex: 'time_spent_string',
        title: <CustomTableTitle title={t('loggedTimeColumn', { defaultValue: 'Logged' })} />,
        width: 80,
        align: 'center' as const,
        render: value => <Typography.Text style={{ fontSize: 12 }}>{value || '-'}</Typography.Text>,
      },
      {
        key: 'overloggedTime',
        dataIndex: 'overlogged_time_string',
        title: (
          <CustomTableTitle title={t('overloggedTimeColumn', { defaultValue: 'Overlogged' })} />
        ),
        width: 80,
        align: 'center' as const,
        render: value => (
          <Typography.Text type={value ? 'danger' : undefined} style={{ fontSize: 12 }}>
            {value || '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'phase',
        dataIndex: 'phase_name',
        title: <CustomTableTitle title={t('phaseColumn', { defaultValue: 'Phase' })} />,
        width: 100,
        render: (_, record) =>
          record.phase_name ? (
            <Tag
              style={{ color: colors.darkGray, borderRadius: 48, fontSize: 11, margin: 0 }}
              color={record.phase_color}
            >
              {record.phase_name}
            </Tag>
          ) : (
            <Typography.Text type="secondary">-</Typography.Text>
          ),
      },
      {
        key: 'labels',
        dataIndex: 'labels',
        title: <CustomTableTitle title={t('labelsColumn', { defaultValue: 'Labels' })} />,
        width: 120,
        render: (_, record) => {
          const labels = record.labels || [];
          if (!labels.length) return <Typography.Text type="secondary">-</Typography.Text>;
          return (
            <Flex gap={2} wrap="nowrap">
              {labels.slice(0, 1).map((label, idx) => (
                <Tag key={idx} color={label.color_code} style={{ margin: 0, fontSize: 11 }}>
                  {decodeHtmlEntities(label.name)}
                </Tag>
              ))}
              {labels.length > 1 && (
                <Tooltip
                  title={labels
                    .slice(1)
                    .map(l => decodeHtmlEntities(l.name))
                    .join(', ')}
                >
                  <Tag style={{ fontSize: 11, margin: 0 }}>+{labels.length - 1}</Tag>
                </Tooltip>
              )}
            </Flex>
          );
        },
      },
      {
        key: 'progress',
        dataIndex: 'progress',
        title: <CustomTableTitle title={t('progressColumn', { defaultValue: 'Progress' })} />,
        width: 70,
        align: 'center' as const,
        sorter: true,
        render: value => (
          <Typography.Text style={{ fontSize: 12 }}>
            {value !== undefined && value !== null ? `${value}%` : '-'}
          </Typography.Text>
        ),
      },
      {
        key: 'subtasksCount',
        dataIndex: 'sub_tasks_count',
        title: <CustomTableTitle title={t('subtasksCountColumn', { defaultValue: 'Subtasks' })} />,
        width: 70,
        align: 'center' as const,
        sorter: true,
        render: value => <Typography.Text style={{ fontSize: 12 }}>{value || '0'}</Typography.Text>,
      },
      {
        key: 'client',
        dataIndex: 'client_name',
        title: <CustomTableTitle title={t('clientColumn', { defaultValue: 'Client' })} />,
        width: 120,
        ellipsis: true,
        sorter: true,
        render: (value: string) => {
          const decoded = decodeHtmlEntities(value);
          return (
            <Typography.Text
              ellipsis={{ tooltip: decoded }}
              style={{ maxWidth: 100, fontSize: 12 }}
            >
              {decoded || '-'}
            </Typography.Text>
          );
        },
      },
    ],
    [
      t,
      filterOptions,
      selectedProjects,
      selectedStatuses,
      selectedPriorities,
      selectedAssignees,
      isDarkMode,
      dispatch,
      handleTaskClick,
    ]
  );

  const filteredColumns = useMemo(() => {
    return allColumns.filter(col => visibleColumns.includes(col.key as string));
  }, [allColumns, visibleColumns]);



  return (
   <Flex vertical gap={16}>
  {!isLoading && tasksList.length === 0 ? (
    <Empty
      description={
        <Flex vertical align="center" gap={8}>
          <Typography.Text>
            {t('noTasksFound', { defaultValue: 'No tasks found' })}
          </Typography.Text>
          <Typography.Text type="secondary">
            {t('noTasksDescription', {
              defaultValue: 'Try adjusting your filters or search criteria',
            })}
          </Typography.Text>
        </Flex>
      }
    />
  ) : (
    <Table
      columns={filteredColumns}
      dataSource={tasksList}
      rowKey={record => record.id || ''}
      loading={isLoading}
      pagination={false}
      scroll={{ x: 'max-content' }}
      style={
        {
          '--all-tasks-fixed-cell-bg': token.colorBgContainer,
          '--all-tasks-row-hover-bg': `color-mix(in srgb, ${token.colorBgContainer} 94%, ${token.colorTextBase} 6%)`,
        } as React.CSSProperties
      }
      onChange={handleTableChange}
      size="small"
      onRow={() => ({
        className: 'all-tasks-table-row',
      })}
      className="all-tasks-table"
    />
  )}

  <TablePagination
    navigationLabel={t('common:paginationNavigation')}
    firstPageLabel={t('common:firstPage')}
    previousPageLabel={t('common:previousPage')}
    nextPageLabel={t('common:nextPage')}
    lastPageLabel={t('common:lastPage')}
    renderDefaultSummary={(range, total) =>
      t('common:paginationSummary', { range, total })
    }
    page={index}
    pageSize={pageSize}
    total={total}
    onPageChange={(nextPage, nextPageSize) => {
      dispatch(setIndex(nextPage));

      if (nextPageSize !== pageSize) {
        dispatch(setPageSize(nextPageSize));
      }
    }}
  />
</Flex>
      ) : (
        <>
          <Table
            columns={filteredColumns}
            dataSource={tasksList}
            rowKey={record => record.id || ''}
            loading={isLoading}
            pagination={false}
            scroll={{ x: 'max-content' }}
            onChange={handleTableChange}
            size="small"
            onRow={() => ({
              className: 'all-tasks-table-row',
            })}
            className="all-tasks-table"
          />

          <TablePagination
            navigationLabel={t('common:paginationNavigation')}
            firstPageLabel={t('common:firstPage')}
            previousPageLabel={t('common:previousPage')}
            nextPageLabel={t('common:nextPage')}
            lastPageLabel={t('common:lastPage')}
            renderDefaultSummary={(range, total) =>
              t('common:paginationSummary', { range, total })
            }
            page={index}
            pageSize={pageSize}
            total={total}
            onPageChange={(nextPage, nextPageSize) => {
              dispatch(setIndex(nextPage));

              if (nextPageSize !== pageSize) {
                dispatch(setPageSize(nextPageSize));
              }

              dispatch(fetchAllTasks());
            }}
            rowsPerPageLabel={t('rowsPerPage', {
              defaultValue: 'Rows per page',
            })}
            variant="dropdown"
          />
        </>
      )}

      <Suspense fallback={<Spin size="small" />}>
        <TaskDrawer />
      </Suspense>
    </Flex>
  );
};

export default memo(AllTasksReportsTable);
