import { useEffect, useState, useMemo, useCallback, useRef, memo } from 'react';
import {
  Button,
  ConfigProvider,
  Flex,
  Table,
  TableColumnsType,
  Tag,
  Typography,
} from '@/shared/antd-imports';
import type { TableProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { ExpandAltOutlined } from '@/shared/antd-imports';

import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import ProjectCell from '@/components/reporting/table-cells/ProjectCell';
import EstimatedVsActualCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/estimated-vs-actual-cell/estimated-vs-actual-cell';
import TasksProgressCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/tasks-progress-cell/tasks-progress-cell';
import LastActivityCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/last-activity-cell/last-activity-cell';
import ProjectStatusCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/project-status-cell/project-status-cell';
import ProjectClientCell from '@/components/reporting/table-cells/ProjectClientCell';
import ProjectTeamCell from '@/components/reporting/table-cells/ProjectTeamCell';
import ProjectManagerCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/project-manager-cell/project-manager-cell';
import ProjectDatesCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/project-dates-cell/project-dates-cell';
import ProjectHealthCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/project-health-cell/project-health-cell';
import ProjectCategoryCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/project-category-cell/project-category-cell';
import ProjectDaysLeftAndOverdueCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/project-days-left-and-overdue-cell/project-days-left-and-overdue-cell';
import ProjectUpdateCell from '@/pages/reporting/projects-reports/components/projects-reports-table/table-cells/project-update-cell/project-update-cell';
import {
  fetchProjectData,
  resetProjectReports,
  setField,
  setIndex,
  setOrder,
  setPageSize,
  setProjectEndDate,
  setProjectHealth,
  setProjectStartDate,
  setProjectStatus,
  toggleProjectReportsDrawer,
} from '@/features/reporting/projectReports/project-reports-slice';
import { colors } from '@/styles/colors';
import CustomTableTitle from '@/components/CustomTableTitle';
import { IRPTProject } from '@/types/reporting/reporting.types';
import ProjectReportsDrawer from '@/features/reporting/projectReports/projectReportsDrawer/ProjectReportsDrawer';
import './projects-reports-table.css';
import { fetchProjectStatuses } from '@/features/projects/lookups/projectStatuses/projectStatusesSlice';
import { fetchProjectHealth } from '@/features/projects/lookups/projectHealth/projectHealthSlice';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import ProjectTeamFilterDropdown from '../projects-reports-filters/project-team-filter-dropdown';
import ProjectStatusFilterDropdown from '../projects-reports-filters/project-status-filter-dropdown';
import ProjectHealthFilterDropdown from '../projects-reports-filters/project-health-filter-dropdown';
import ProjectCategoriesFilterDropdown from '../projects-reports-filters/project-categories-filter-dropdown';
import ProjectManagersFilterDropdown from '../projects-reports-filters/project-managers-filter-dropdown';
import ProjectClientFilterDropdown from '../projects-reports-filters/project-client-filter-dropdown';
import ProjectPriorityFilterDropdown from '../projects-reports-filters/project-priority-filter-dropdown';
import { useProjectRoomSync } from '@/hooks/useProjectRoomSync';
import TablePagination from '@/components/TablePagination';

const ProjectsReportsTable = () => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation('reporting-projects');
 const { socket } = useSocket();

  const [selectedProject, setSelectedProject] = useState<IRPTProject | null>(null);
  const { projectStatuses, loading: projectStatusesLoading } = useAppSelector(
    state => state.projectStatusesReducer
  );
  const { projectHealths, loading: projectHealthsLoading } = useAppSelector(
    state => state.projectHealthReducer
  );


  const {
    projectList,
    isLoading,
    total,
    index,
    pageSize,
    order,
    field,
    searchQuery,
    selectedProjectStatuses,
    selectedProjectHealths,
    selectedProjectCategories,
    selectedProjectManagers,
    selectedClients,
    selectedProjectPriorities,
    teams,
    archived,
  } = useAppSelector(state => state.projectReportsReducer);

  const projectIds = useMemo(
    () => new Set(projectList.map(p => p.id).filter((id): id is string => Boolean(id))),
    [projectList]
  );
  useProjectRoomSync(projectIds);

  const columnsVisibility = useAppSelector(state => state.projectReportsTableColumnsReducer);

  const handleHealthChangeResponse = useCallback(
    (data: { id: string; health_id: string; color_code: string; name: string }) => {
      dispatch(setProjectHealth(data));
    },
    [dispatch]
  );

  const handleStatusChangeResponse = useCallback(
    (data: { id: string; status: string; status_name: string; status_color: string }) => {
      dispatch(setProjectStatus(data));
    },
    [dispatch]
  );

  const handleEndDateChangeResponse = useCallback(
    (data: { project_id: string; end_date: string }) => {
      dispatch(
        setProjectEndDate({
          id: data.project_id,
          end_date: data.end_date,
        })
      );
    },
    [dispatch]
  );

  const handleStartDateChangeResponse = useCallback(
    (data: { project_id: string; start_date: string }) => {
      dispatch(
        setProjectStartDate({
          id: data.project_id,
          start_date: data.start_date,
        })
      );
    },
    [dispatch]
  );

  useEffect(() => {
    if (!socket) return;
    socket.on(SocketEvents.PROJECT_HEALTH_CHANGE.toString(), handleHealthChangeResponse);
    socket.on(SocketEvents.PROJECT_STATUS_CHANGE.toString(), handleStatusChangeResponse);
    socket.on(SocketEvents.PROJECT_END_DATE_CHANGE.toString(), handleEndDateChangeResponse);
    socket.on(SocketEvents.PROJECT_START_DATE_CHANGE.toString(), handleStartDateChangeResponse);
    return () => {
      socket.off(SocketEvents.PROJECT_HEALTH_CHANGE.toString(), handleHealthChangeResponse);
      socket.off(SocketEvents.PROJECT_STATUS_CHANGE.toString(), handleStatusChangeResponse);
      socket.off(SocketEvents.PROJECT_END_DATE_CHANGE.toString(), handleEndDateChangeResponse);
      socket.off(SocketEvents.PROJECT_START_DATE_CHANGE.toString(), handleStartDateChangeResponse);
    };
  }, [
    socket,
    handleHealthChangeResponse,
    handleStatusChangeResponse,
    handleEndDateChangeResponse,
    handleStartDateChangeResponse,
  ]);

  const handleDrawerOpen = useCallback(
    (record: IRPTProject) => {
      setSelectedProject(record);
      dispatch(toggleProjectReportsDrawer());
    },
    [dispatch]
  );

  const getColumnSortOrder = useCallback(
    (sortField: string): 'ascend' | 'descend' | null => {
      if (field !== sortField || !order) return null;
      return order.toLowerCase().startsWith('desc') ? 'descend' : 'ascend';
    },
    [field, order]
  );

  const columns: TableColumnsType<IRPTProject> = useMemo(
    () => [
      {
        key: 'name',
        dataIndex: 'name',
        title: <CustomTableTitle title={t('projectColumn')} />,
        width: 300,
        sorter: true,
        sortOrder: getColumnSortOrder('name'),
        fixed: 'left' as const,
        onCell: record => ({
          onClick: () => handleDrawerOpen(record as IRPTProject),
        }),
        render: (_, record: { id: string; name: string; color_code: string }) => (
          <Flex gap={16} align="center" justify="space-between">
            <ProjectCell
              projectId={record.id}
              project={record.name}
              projectColor={record.color_code}
            />
            <Button
              className="hidden group-hover:flex"
              type="text"
              style={{
                backgroundColor: colors.transparent,
                padding: 0,
                height: 22,
                alignItems: 'center',
                gap: 8,
              }}
            >
              {t('openButton')} <ExpandAltOutlined />
            </Button>
          </Flex>
        ),
      },
      {
        key: 'estimatedVsActual',
        title: (
          <CustomTableTitle
            title={t('estimatedVsActualColumn')}
            tooltip={t('estimatedVsActualTooltip', {
              defaultValue: 'All-time totals, including archived tasks',
            })}
          />
        ),
        render: record => (
          <EstimatedVsActualCell
            actualTime={record.actual_time || 0}
            actualTimeString={record.actual_time_string}
            estimatedTime={record.estimated_time * 60 || 0}
            estimatedTimeString={record.estimated_time_string}
          />
        ),
        width: 230,
      },
      {
        key: 'tasksProgress',
        title: <CustomTableTitle title={t('tasksProgressColumn')} />,
        render: record => <TasksProgressCell tasksStat={record.tasks_stat} />,
        width: 200,
      },
      {
        key: 'lastActivity',
        dataIndex: 'last_activity',
        sortOrder: getColumnSortOrder('last_activity'),
        title: <CustomTableTitle title={t('lastActivityColumn')} />,
        sorter: true,
        render: (_, record: IRPTProject) => (
          <LastActivityCell activity={record.last_activity?.last_activity_string ?? ''} />
        ),
        width: 200,
      },
      {
        key: 'status',
        dataIndex: 'status_name',
        sortOrder: getColumnSortOrder('status_name'),
        title: <CustomTableTitle title={t('statusColumn')} />,
        sorter: true,
        filterDropdown: () => (
          <div className="table-filter-menu-popup">
            <ProjectStatusFilterDropdown inline />
          </div>
        ),
        filtered: Boolean(selectedProjectStatuses?.length),
        render: (_, record: IRPTProject) => (
          <ProjectStatusCell
            currentStatus={record.status_id}
            projectId={record.id}
          />
        ),
        width: 200,
      },
      {
        key: 'priority',
        dataIndex: 'priority_name',
        sortOrder: getColumnSortOrder('priority_name'),
        title: (
          <CustomTableTitle
            title={t('priorityColumn', { defaultValue: 'Priority' })}
          />
        ),
        sorter: true,

        filterDropdown: () => (
          <div className="table-filter-menu-popup">
            <ProjectPriorityFilterDropdown inline />
          </div>
        ),

        filtered: Boolean(selectedProjectPriorities?.length),
        render: (_, record: IRPTProject) =>
          record.priority_name ? (
            <Tag
              color={record.priority_color || undefined}
              style={{ margin: 0 }}
            >
              {record.priority_name}
            </Tag>
          ) : (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              -
            </Typography.Text>
          ),
        width: 140,
      },
      {
        key: 'dates',
        dataIndex: 'end_date',
        title: <CustomTableTitle title={t('datesColumn')} />,
        render: (_, record: IRPTProject) => (
          <ProjectDatesCell
            projectId={record.id}
            startDate={record.start_date}
            endDate={record.end_date}
          />
        ),
        width: 275,
      },
      {
        key: 'daysLeft',
        dataIndex: 'days_left',
        sortOrder: getColumnSortOrder('days_left'),
        title: <CustomTableTitle title={t('daysLeftColumn')} />,
        sorter: true,
        render: (_, record: IRPTProject) => (
          <ProjectDaysLeftAndOverdueCell
            daysLeft={record.days_left}
            isOverdue={record.is_overdue}
            isToday={record.is_today}
          />
        ),
        width: 200,
      },
      {
        key: 'projectHealth',
        dataIndex: 'health_name',
        sortOrder: getColumnSortOrder('health_name'),
        title: <CustomTableTitle title={t('projectHealthColumn')} />,
        sorter: true,
        filterDropdown: () => (
          <div className="table-filter-menu-popup">
            <ProjectHealthFilterDropdown inline />
          </div>
        ),
        filtered: Boolean(selectedProjectHealths?.length),
        render: (_, record: IRPTProject) => (
          <ProjectHealthCell
            value={record.project_health}
            label={record.health_name}
            color={record.health_color}
            projectId={record.id}
          />
        ),
        width: 200,
      },
      {
        key: 'category',
        dataIndex: 'category_name',
        sortOrder: getColumnSortOrder('category_name'),
        title: <CustomTableTitle title={t('categoryColumn')} />,
        sorter: true,
        filterDropdown: () => (
          <div className="table-filter-menu-popup">
            <ProjectCategoriesFilterDropdown inline />
          </div>
        ),
        filtered: Boolean(selectedProjectCategories?.length),
        onCell: () => ({ className: 'category-cell' }),
        render: (_, record: IRPTProject) => {
          const catName = record.category_name || '';
          return (
            <ProjectCategoryCell
              projectId={record.id}
              id={record.category_id || ''}
              name={catName}
              color_code={record.category_color || ''}
            />
          );
        },
        width: 200,
      },
      {
        key: 'projectUpdate',
        dataIndex: 'comment',
        sortOrder: getColumnSortOrder('comment'),
        title: <CustomTableTitle title={t('projectUpdateColumn')} />,
        sorter: true,
        onCell: () => ({ className: 'project-update-cell' }),
        render: (_, record: IRPTProject) =>
          record.comment ? <ProjectUpdateCell updates={record.comment} /> : '-',
        width: 200,
      },

      {
        key: 'client',
        dataIndex: 'client',
        sortOrder: getColumnSortOrder('client'),
        title: <CustomTableTitle title={t('clientColumn')} />,
        sorter: true,
        filterDropdown: () => (
          <div className="table-filter-menu-popup">
            <ProjectClientFilterDropdown inline />
          </div>
        ),
        filtered: Boolean(selectedClients?.length),
        render: (_, record: IRPTProject) => {
          const clientName = record.client;
          return clientName ? <ProjectClientCell client={clientName} /> : '-';
        },
        width: 200,
      },

      {
        key: 'team',
        dataIndex: 'team_name',
        sortOrder: getColumnSortOrder('team_name'),
        title: <CustomTableTitle title={t('teamColumn')} />,
        sorter: true,
        filterDropdown: () => (
          <div className="table-filter-menu-popup">
            <ProjectTeamFilterDropdown inline />
          </div>
        ),
        filtered: Boolean(teams?.some(team => team.selected)),
        render: (_, record: IRPTProject) =>
          record.team_name ? <ProjectTeamCell team={record.team_name} /> : '-',
        width: 200,
      },
      {
        key: 'projectManager',
        dataIndex: 'project_manager_name',
        sortOrder: getColumnSortOrder('project_manager_name'),
        title: <CustomTableTitle title={t('projectManagerColumn')} />,
        sorter: true,
        filterDropdown: () => (
          <div className="table-filter-menu-popup">
            <ProjectManagersFilterDropdown inline />
          </div>
        ),

        filtered: Boolean(selectedProjectManagers?.length),
        render: (_, record: IRPTProject) =>
          record.project_manager ? (
            <ProjectManagerCell manager={record.project_manager} />
          ) : (
            '-'
          ),
        width: 200,
      },
    ],
    [
      t,
      getColumnSortOrder,
      handleDrawerOpen,
      projectStatuses,
      selectedProjectStatuses,
      selectedProjectHealths,
      selectedProjectCategories,
      selectedProjectManagers,
      selectedClients,
      selectedProjectPriorities,
      teams,
      projectList,
    ]
  );

  const visibleColumns = useMemo(
    () => columns.filter(col => columnsVisibility[col.key as string]),
    [columns, columnsVisibility]
  );

  const handleTableChange = useCallback(
    (_pagination: any, _filters: any, sorter: any, extra: any) => {
      if (extra.action !== 'sort') return;

      const activeSorter = Array.isArray(sorter) ? sorter[0] : sorter;
      dispatch(setField(activeSorter?.order ? activeSorter.field : 'name'));
      dispatch(
        setOrder(
          activeSorter?.order === 'descend'
            ? 'desc'
            : activeSorter?.order === 'ascend'
              ? 'asc'
              : ''
        )
      );
      dispatch(setIndex(1));
    },
    [dispatch, pageSize]
  );

  const hasAttemptedStatusesFetchRef = useRef(false);
  const hasAttemptedHealthFetchRef = useRef(false);

  useEffect(() => {
    if (
      !hasAttemptedStatusesFetchRef.current &&
      projectStatuses.length === 0 &&
      !projectStatusesLoading
    ) {
      hasAttemptedStatusesFetchRef.current = true;
      dispatch(fetchProjectStatuses());
    }
    if (
      !hasAttemptedHealthFetchRef.current &&
      projectHealths.length === 0 &&
      !projectHealthsLoading
    ) {
      hasAttemptedHealthFetchRef.current = true;
      dispatch(fetchProjectHealth());
    }
  }, [
    dispatch,
    projectStatuses.length,
    projectStatusesLoading,
    projectHealths.length,
    projectHealthsLoading,
  ]);

  useEffect(() => {
    if (!isLoading) dispatch(fetchProjectData());
  }, [
    dispatch,
    searchQuery,
    selectedProjectStatuses,
    selectedProjectHealths,
    selectedProjectCategories,
    selectedProjectManagers,
    selectedClients,
    selectedProjectPriorities,
    teams,
    archived,
    index,
    pageSize,
    order,
    field,
  ]);


  useEffect(() => {
    return () => {
      dispatch(resetProjectReports());
    };
  }, [dispatch]);

  const tableRowProps = useMemo(
    () => ({
      style: { height: 56, cursor: 'pointer' },
      className: 'group',
    }),
    []
  );

  const tableConfig = useMemo(
    () => ({
      theme: {
        components: {
          Table: {
            cellPaddingBlock: 12,
            cellPaddingInline: 10,
          },
        },
      },
    }),
    []
  );

  const scrollConfig = useMemo(() => ({ x: 'max-content' }), []);
  const getRowKey = useCallback((record: IRPTProject) => record.id, []);
  const getRowProps = useCallback(() => tableRowProps, [tableRowProps]);

  return(
    <ConfigProvider {...tableConfig}>
      <Table
        className="projects-reports-table"
        columns={visibleColumns}
        dataSource={projectList}
        pagination={false}
        scroll={scrollConfig}
        loading={isLoading}
        onChange={handleTableChange}
        rowKey={getRowKey}
        onRow={getRowProps}
      />

      <TablePagination
        navigationLabel={t('common:paginationNavigation')}
        firstPageLabel={t('common:firstPage')}
        previousPageLabel={t('common:previousPage')}
        nextPageLabel={t('common:nextPage')}
        lastPageLabel={t('common:lastPage')}
        renderDefaultSummary={(range, total) => t('common:paginationSummary', { range, total })}
        page={index}
        pageSize={pageSize}
        total={total}
        onPageChange={(nextPage, nextPageSize) => {
          dispatch(setIndex(nextPage));
          dispatch(setPageSize(nextPageSize));
        }}
        rowsPerPageLabel={t('myTasksView.rowsPerPage', {
          defaultValue: 'Rows per page',
        })}
        variant="dropdown"
      />

      {createPortal(<ProjectReportsDrawer selectedProject={selectedProject} />, document.body)}
    </ConfigProvider>
  );
};

export default memo(ProjectsReportsTable);