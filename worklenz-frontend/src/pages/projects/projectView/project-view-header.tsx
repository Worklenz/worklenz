import {
  Button,
  Dropdown,
  Flex,
  Tag,
  Tooltip,
  Typography,
  ArrowLeftOutlined,
  BellFilled,
  BellOutlined,
  CalendarOutlined,
  DownOutlined,
  EditOutlined,
  ImportOutlined,
  SaveOutlined,
  SettingOutlined,
  SyncOutlined,
  UsergroupAddOutlined,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { releaseDocsEditors } from '@/pages/projects/project-view-1/docs/docs-editor-release';
import { useState, useCallback, useMemo, memo, useRef, useEffect, lazy, Suspense, Profiler } from 'react';
import { isTaskListProfilingEnabled, recordTaskListRender } from '@/components/task-list-v2/task-list-profiling';
import { createPortal, flushSync } from 'react-dom';


import { colors } from '@/styles/colors';
import { getContrastColor } from '@/utils/colorUtils';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { SocketEvents } from '@/shared/socket-events';
import { useAuthService } from '@/hooks/useAuth';
import { useSocket } from '@/socket/socketContext';
import {
  setProject,
  setImportTaskTemplateDrawerOpen,
  setRefreshTimestamp,
  getProject,
} from '@features/project/project.slice';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import { openCreateIssueModal } from '@/features/projects/singleProject/create-issue/create-issue-modal.slice';
import {
  addTask,
  fetchTaskGroups,
  fetchTaskListColumns,
  IGroupBy,
} from '@features/tasks/tasks.slice';
import ProjectStatusIcon from '@/components/common/project-status-icon/project-status-icon';
import { formatDate } from '@/utils/timeUtils';
import { toggleSaveAsTemplateDrawer, openSaveAsTemplateDrawer } from '@/features/projects/projectsSlice';
import { fetchProjectData, setProjectId, setProjectData } from '@/features/project/project-drawer.slice';
import { openProjectSettingsModal } from '@/features/project/project-settings-modal.slice';
import { setSelectedTaskId, setShowTaskDrawer } from '@/features/task-drawer/task-drawer.slice';
import { ITaskCreateRequest } from '@/types/tasks/task-create-request.types';
import { DEFAULT_TASK_NAME, UNMAPPED } from '@/shared/constants';
import { IProjectTask } from '@/types/project/projectTasksViewModel.types';
import { getGroupIdByGroupedColumn } from '@/services/task-list/taskList.service';
import logger from '@/utils/errorLogger';
import { toggleProjectMemberDrawer } from '@/features/projects/singleProject/members/projectMembersSlice';
import useIsProjectManager from '@/hooks/useIsProjectManager';
import useProjectPermissions from '@/hooks/useProjectPermissions';
import useTabSearchParam from '@/hooks/useTabSearchParam';
import { addTaskCardToTheTop, fetchBoardTaskGroups } from '@/features/board/board-slice';
import { fetchPhasesByProjectId } from '@/features/projects/singleProject/phase/phases.slice';
import { fetchEnhancedKanbanGroups } from '@/features/enhanced-kanban/enhanced-kanban.slice';
import { fetchProjectReleases } from '@/features/projects/singleProject/releases/releases.slice';
import {
  fetchTasksV3,
  setIncludeArchived,
  setLoading,
} from '@/features/task-management/task-management.slice';
import type { RootState } from '@/app/store';
import { useStore } from 'react-redux';
import { fetchStatuses } from '@/features/taskAttributes/taskStatusSlice';
import { isFreeUser } from '@/utils/subscription-utils';
import { ProjectIntegrationsButton } from '@/components/projects/integrations/ProjectIntegrationsButton';
import useTaskCreationPermission from '@/hooks/useTaskCreationPermission';
import { isUserGuest } from '@/lib/project/project-view-guest';
import { getImportProgress } from '@/api/imports';
import styles from './project-view-header.module.css';

const CSV_IMPORT_SOURCE = { key: 'csv', label: 'CSV', icon: null };
const ImportSourceModal = lazy(() => import('@/pages/settings/import-export/ImportSourceModal'));

const ProjectViewHeader = memo(() => {
  const navigate = useNavigate();
  const { t } = useTranslation('project-view/project-view-header');
  const dispatch = useAppDispatch();
  const { tab } = useTabSearchParam();
  const { canCreateTask } = useTaskCreationPermission();
  const authService = useAuthService();
  const currentSession = useMemo(() => authService.getCurrentSession(), [authService]);
  const isOwnerOrAdmin = useMemo(() => authService.isOwnerOrAdmin(), [authService]);
  const isProjectManager = useIsProjectManager();
  const { permissions } = useProjectPermissions();

  const { socket } = useSocket();

  const reduxStore = useStore<RootState>();
  const selectedProject = useAppSelector(state => state.projectReducer.project);
  const projectId = useAppSelector(state => state.projectReducer.projectId);
  const groupBy = useAppSelector(state => state.taskReducer.groupBy);

  const isGuest = useMemo(() => isUserGuest(selectedProject), [selectedProject]);
  const isSoftwareProject = isSoftwareProjectType(selectedProject?.project_type);
  const createTaskLabel = isSoftwareProject
    ? t('createIssue', { defaultValue: 'Create work item' })
    : t('createTask', { defaultValue: 'Create task' });
  const createTaskTooltip = isSoftwareProject
    ? t('createIssueTooltip', { defaultValue: 'Create a new work item' })
    : t('createTaskTooltip', { defaultValue: 'Create a new task' });

  const [creatingTask, setCreatingTask] = useState(false);
  const [subscriptionLoading, setSubscriptionLoading] = useState(false);
  const [isCsvImportOpen, setIsCsvImportOpen] = useState(false);
  const [hasOpenedCsvImport, setHasOpenedCsvImport] = useState(false);
  const projectTasksFetching = useAppSelector(state => state.taskManagement.loading);
  const [isBackButtonHovered, setIsBackButtonHovered] = useState(false);

  const subscriptionTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const handleRefresh = useCallback(() => {
    if (!projectId) return;
    dispatch(setLoading(true));

    const run = async () => {
      try {
        const projectPromise = dispatch(getProject(projectId)).unwrap();
        switch (tab) {
          case 'tasks-list':
            await Promise.allSettled([
              projectPromise,
              dispatch(fetchStatuses(projectId)).unwrap(),
              dispatch(fetchTaskListColumns(projectId)).unwrap(),
              dispatch(fetchPhasesByProjectId(projectId)).unwrap(),
              dispatch(fetchTasksV3(projectId)).unwrap(),
            ]);
            dispatch(setRefreshTimestamp());
            break;
          case 'board':
            await Promise.allSettled([
              projectPromise,
              dispatch(fetchEnhancedKanbanGroups(projectId)).unwrap(),
            ]);
            break;
          case 'releases':
            await Promise.allSettled([
              projectPromise,
              dispatch(fetchProjectReleases(projectId)).unwrap(),
            ]);
            dispatch(setRefreshTimestamp());
            break;
          case 'sprints': {
            // Load phases first so completed-sprint status is known before
            // deciding include_archived for the task fetch.
            await Promise.allSettled([
              projectPromise,
              dispatch(fetchPhasesByProjectId(projectId)).unwrap(),
            ]);
            const { taskReducer, phaseReducer } = reduxStore.getState();
            const selectedPhaseIds = taskReducer.phases;
            const needsArchived = phaseReducer.phaseList.some(
              phase =>
                !!phase.id &&
                selectedPhaseIds.includes(phase.id) &&
                phase.sprint_status === 'completed'
            );
            dispatch(setIncludeArchived(needsArchived));
            await Promise.allSettled([dispatch(fetchTasksV3(projectId)).unwrap()]);
            dispatch(setRefreshTimestamp());
            break;
          }
          case 'workload':
          case 'roadmap':
          case 'finance':
          case 'reports':
          case 'project-insights-member-overview':
          case 'all-attachments':
          case 'members':
          case 'updates':
          case 'docs':
            await Promise.all([
              projectPromise,
              new Promise(resolve => setTimeout(resolve, 1000)), // minimum 1s spin
            ]);
            dispatch(setRefreshTimestamp());
            break;
        }
      } catch (error) {
        logger.error('Error refreshing project data:', error);
      } finally {
        dispatch(setLoading(false));
      }
    };

    run();
  }, [dispatch, projectId, reduxStore, tab]);
  const handleSubscribe = useCallback(() => {
    if (!selectedProject?.id || !socket || subscriptionLoading) return;

    try {
      setSubscriptionLoading(true);
      const newSubscriptionState = !selectedProject.subscribed;

      if (subscriptionTimeoutRef.current) {
        clearTimeout(subscriptionTimeoutRef.current);
      }

      socket.emit(SocketEvents.PROJECT_SUBSCRIBERS_CHANGE.toString(), {
        project_id: selectedProject.id,
        user_id: currentSession?.id,
        team_member_id: currentSession?.team_member_id,
        mode: newSubscriptionState ? 0 : 1,
      });

      const handleResponse = (response: any) => {
        try {
          dispatch(setProject({ ...selectedProject, subscribed: newSubscriptionState }));
        } catch (error) {
          logger.error('Error handling project subscription response:', error);
          dispatch(setProject({ ...selectedProject, subscribed: selectedProject.subscribed }));
        } finally {
          setSubscriptionLoading(false);
          if (subscriptionTimeoutRef.current) {
            clearTimeout(subscriptionTimeoutRef.current);
            subscriptionTimeoutRef.current = null;
          }
        }
      };

      socket.once(SocketEvents.PROJECT_SUBSCRIBERS_CHANGE.toString(), handleResponse);

      subscriptionTimeoutRef.current = setTimeout(() => {
        setSubscriptionLoading(false);
        logger.error('Project subscription timeout - no response from server');
        subscriptionTimeoutRef.current = null;
      }, 5000);
    } catch (error) {
      logger.error('Error updating project subscription:', error);
      setSubscriptionLoading(false);
    }
  }, [selectedProject, socket, subscriptionLoading, currentSession, dispatch]);

  const handleSettingsClick = useCallback(() => {
    if (selectedProject?.id) {
      dispatch(setProjectId(selectedProject.id));
      dispatch(fetchProjectData(selectedProject.id))
        .unwrap()
        .then(() => {
          dispatch(openProjectSettingsModal());
        })
        .catch(error => {
          logger.error('Failed to fetch project data from project view:', error);
          // Fall back to already-loaded project view data so members still see manager, etc.
          if (selectedProject) {
            dispatch(setProjectData(selectedProject));
          }
          dispatch(openProjectSettingsModal());
        });
    }
  }, [dispatch, selectedProject]);

  const handleCreateTask = useCallback(() => {
    if (isSoftwareProject) {
      dispatch(openCreateIssueModal());
      return;
    }
    if (!selectedProject?.id || !currentSession?.id || !socket) return;

    try {
      setCreatingTask(true);

      const body: Partial<ITaskCreateRequest> = {
        name: t('defaultTaskName', { defaultValue: 'Untitled Task' }),
        project_id: selectedProject.id,
        reporter_id: currentSession.id,
        team_id: currentSession.team_id,
      };

      const handleTaskCreated = (task: IProjectTask) => {
        if (task.id) {
          dispatch(setSelectedTaskId(task.id));
          dispatch(setShowTaskDrawer(true));

          const groupId = groupBy === IGroupBy.PHASE ? UNMAPPED : getGroupIdByGroupedColumn(task);
          if (groupId) {
            if (tab === 'board') {
              dispatch(addTaskCardToTheTop({ sectionId: groupId, task }));
            } else {
              dispatch(addTask({ task, groupId }));
            }
            socket.emit(SocketEvents.GET_TASK_PROGRESS.toString(), task.id);
          }
        }
        setCreatingTask(false);
      };

      socket.once(SocketEvents.QUICK_TASK.toString(), handleTaskCreated);
      socket.emit(SocketEvents.QUICK_TASK.toString(), JSON.stringify(body));
    } catch (error) {
      logger.error('Error creating task', error);
      setCreatingTask(false);
    }
  }, [
    isSoftwareProject,
    selectedProject?.id,
    currentSession,
    socket,
    dispatch,
    groupBy,
    tab,
    t,
  ]);

  const handleImportTaskTemplate = useCallback(() => {
    if (isFreeUser(currentSession)) {
      dispatch(toggleUpgradeModal('project_view_header'));
    } else {
      dispatch(setImportTaskTemplateDrawerOpen(true));
    }
  }, [dispatch, currentSession]);

  const handleImportTasksFromCsv = useCallback(() => {
    setHasOpenedCsvImport(true);
    setIsCsvImportOpen(true);
  }, []);

  const handleCsvImportRefresh = useCallback(() => {
    if (!projectId) return;
    dispatch(setLoading(true));

    const run = async () => {
      try {
        const projectPromise = dispatch(getProject(projectId)).unwrap();
        switch (tab) {
          case 'tasks-list': {
            await Promise.allSettled([
              projectPromise,
              dispatch(fetchStatuses(projectId)).unwrap(),
              dispatch(fetchTaskListColumns(projectId)).unwrap(),
              dispatch(fetchPhasesByProjectId(projectId)).unwrap(),
              dispatch(fetchTasksV3(projectId)).unwrap(),
            ]);
            dispatch(setRefreshTimestamp());
            break;
          }
          case 'board': {
            await Promise.allSettled([
              projectPromise,
              dispatch(fetchEnhancedKanbanGroups(projectId)).unwrap(),
            ]);
            break;
          }
          default:
            await Promise.all([
              projectPromise,
              new Promise(resolve => setTimeout(resolve, 1000)),
            ]);
            dispatch(setRefreshTimestamp());
            break;
        }
      } catch (error) {
        logger.error('Error refreshing project data after CSV import:', error);
      } finally {
        dispatch(setLoading(false));
      }
    };

    run();
  }, [dispatch, projectId, tab]);

  const handleNavigateToProjects = useCallback(() => {
    releaseDocsEditors();
    navigate('/worklenz/projects');
  }, [navigate]);

  const handleSaveAsTemplate = useCallback(() => {
    if (isFreeUser(currentSession)) {
      dispatch(toggleUpgradeModal('project_view_header'));
    } else {
      dispatch(openSaveAsTemplateDrawer());
    }
  }, [dispatch, currentSession]);

  const handleInvite = useCallback(() => {
    dispatch(toggleProjectMemberDrawer());
  }, [dispatch]);

  const dropdownItems = useMemo(
    () => [
      {
        key: 'import',
        label: (
          <div
            style={{ width: '100%', margin: 0, padding: 0 }}
            onClick={handleImportTaskTemplate}
            title={t('importTaskTooltip', { defaultValue: 'Import task from template' })}
          >
            <ImportOutlined /> {t('importTask', { defaultValue: 'Import task' })}
          </div>
        ),
      },
      {
        key: 'import-csv',
        label: (
          <div
            style={{ width: '100%', margin: 0, padding: 0 }}
            onClick={handleImportTasksFromCsv}
            title={t('importTasksFromCsvTooltip', { defaultValue: 'Import tasks from a CSV file' })}
          >
            <ImportOutlined /> {t('importTasksFromCsv', { defaultValue: 'Import tasks from CSV' })}
          </div>
        ),
      },
    ],
    [handleImportTaskTemplate, handleImportTasksFromCsv, t]
  );

  const projectAttributes = useMemo(() => {
    if (!selectedProject) return null;

    const elements = [];

    if (isSoftwareProjectType(selectedProject.project_type)) {
      elements.push(
        <Tooltip
          key="software-type-tooltip"
          title={t('softwareProjectTooltip', {
            defaultValue: 'Software project — issues, backlog, and sprints',
          })}
        >
          <Tag
            key="software-type"
            color="blue"
            style={{
              margin: 0,
              border: 'none',
            }}
          >
            <span style={{ fontSize: 12 }}>
              {t('softwareProjectTag', { defaultValue: 'Software' })}
            </span>
          </Tag>
        </Tooltip>
      );
    }

    if (selectedProject.category_id) {
      const bgColor = selectedProject.category_color || colors.vibrantOrange;
      const textColor = getContrastColor(bgColor);
      elements.push(
        <Tooltip
          key="category-tooltip"
          title={`${t('projectCategoryTooltip', { defaultValue: 'Project category' })}: ${decodeHtmlEntities(selectedProject.category_name)}`}
        >
          <Tag
            key="category"
            style={{
              backgroundColor: bgColor,
              border: 'none',
              margin: 0,
            }}
          >
            <span style={{ fontSize: 12, color: textColor }}>{decodeHtmlEntities(selectedProject.category_name)}</span>
          </Tag>
        </Tooltip>
      );
    }

    if (selectedProject.status) {
      elements.push(
        <Tooltip
          key="status"
          title={`${t('projectStatusTooltip', { defaultValue: 'Project status' })}: ${selectedProject.status}`}
        >
          <ProjectStatusIcon
            iconName={selectedProject.status_icon || ''}
            color={selectedProject.status_color || ''}
            statusName={selectedProject.status}
            showName={true}
          />
        </Tooltip>
      );
    }

    if (selectedProject.start_date || selectedProject.end_date) {
      const tooltipContent = (
        <Typography.Text>
          {t('projectDatesInfo', { defaultValue: 'Project timeline information' })}
          <br />
          {selectedProject.start_date &&
            `${t('startDate', { defaultValue: 'Start date' })}: ${formatDate(new Date(selectedProject.start_date))}`}
          {selectedProject.end_date && (
            <>
              <br />
              {`${t('endDate', { defaultValue: 'End date' })}: ${formatDate(new Date(selectedProject.end_date))}`}
            </>
          )}
        </Typography.Text>
      );

      elements.push(
        <Tooltip key="dates" title={tooltipContent}>
          <CalendarOutlined style={{ fontSize: 16 }} />
        </Tooltip>
      );
    }

    return (
      <Flex gap={8} align="center">
        {elements}
      </Flex>
    );
  }, [selectedProject, t]);

  // One poll timer per import job so concurrent CSV imports don't cancel each
  // other's polling and every terminal job can trigger its own refresh.
  const importRefreshTimersRef = useRef<Map<string, NodeJS.Timeout>>(new Map());
  const handleCsvImportRefreshRef = useRef(handleCsvImportRefresh);

  useEffect(() => {
    handleCsvImportRefreshRef.current = handleCsvImportRefresh;
  }, [handleCsvImportRefresh]);

  const readPendingImportJobs = (): string[] => {
    try {
      const raw = localStorage.getItem('worklenz.imports.pending_jobs');
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    } catch {
      return [];
    }
  };

  const stopImportPolling = useCallback((jobId: string) => {
    const timer = importRefreshTimersRef.current.get(jobId);
    if (timer) {
      clearTimeout(timer);
    }
    importRefreshTimersRef.current.delete(jobId);
  }, []);

  const pollImportJob = useCallback(
    (jobId: string, targetProjectId: string) => {
      const poll = async (): Promise<void> => {
        try {
          const progress = await getImportProgress(jobId);
          const status = progress?.job?.status;
          const jobProjectId = progress?.job?.target_project_id;

          if (status === 'success' || status === 'failed') {
            stopImportPolling(jobId);
            // Refresh the project this job targeted. Each terminal job refreshes
            // independently, so a job finishing early can't stop the polling of
            // another in-flight import.
            if (jobProjectId === targetProjectId) {
              handleCsvImportRefreshRef.current();
            }
            return;
          }
        } catch {
          // transient error: keep polling this job
        }

        // Reschedule only while this job is still being tracked (i.e. not
        // terminal and the component hasn't unmounted).
        if (importRefreshTimersRef.current.has(jobId)) {
          importRefreshTimersRef.current.set(jobId, setTimeout(poll, 2000));
        }
      };

      // Register the job before the first tick so unmount cleanup can cancel it.
      importRefreshTimersRef.current.set(jobId, setTimeout(poll, 0));
    },
    [stopImportPolling]
  );

  const waitForImportAndRefresh = useCallback(
    (targetProjectId: string) => {
      setIsCsvImportOpen(false);

      for (const jobId of readPendingImportJobs()) {
        // Skip jobs that already have an active poll so starting a second import
        // can't restart or cancel the first job's polling.
        if (importRefreshTimersRef.current.has(jobId)) continue;
        pollImportJob(jobId, targetProjectId);
      }
    },
    [pollImportJob]
  );

  const headerActions = useMemo(() => {
    const actions = [];

    if (permissions.saveAsTemplate && !isGuest) {
      actions.push(
        <Tooltip
          key="template"
          title={t('saveAsTemplateTooltip', { defaultValue: 'Save this project as a template' })}
        >
          <Button
            className={styles.actionButton}
            shape="circle"
            icon={<SaveOutlined />}
            onClick={handleSaveAsTemplate}
          />
        </Tooltip>
      );
    }

    actions.push(
      <Tooltip
        key="settings"
        title={
          isGuest
            ? t('settingsDisabledForGuest', { defaultValue: 'Project settings are not accessible for guest users' })
            : t('settingsTooltip', { defaultValue: 'Open project settings' })
        }
      >
        <Button
          className={styles.actionButton}
          shape="circle"
          icon={<SettingOutlined />}
          onClick={handleSettingsClick}
          disabled={isGuest}
        />
      </Tooltip>
    );

    if ((isOwnerOrAdmin || isProjectManager) && !isGuest) {
      actions.push(
        <ProjectIntegrationsButton
          key="integrations"
          className={styles.subscribeButton}
          labelClassName={styles.buttonLabel}
          projectId={selectedProject?.id || ''}
          projectName={decodeHtmlEntities(selectedProject?.name)}
        />
      );
    }

    actions.push(
      <Tooltip
        key="subscribe"
        title={
          selectedProject?.subscribed
            ? t('unsubscribeTooltip', { defaultValue: 'Unsubscribe from project notifications' })
            : t('subscribeTooltip', { defaultValue: 'Subscribe to project notifications' })
        }
      >
        <Button
          className={styles.subscribeButton}
          shape="round"
          loading={subscriptionLoading}
          icon={selectedProject?.subscribed ? <BellFilled /> : <BellOutlined />}
          onClick={handleSubscribe}
        >
          <span className={styles.buttonLabel}>
            {selectedProject?.subscribed
              ? t('unsubscribe', { defaultValue: 'Unsubscribe' })
              : t('subscribe', { defaultValue: 'Subscribe' })}
          </span>
        </Button>
      </Tooltip>
    );

    if (permissions.members.add && !isGuest) {
      actions.push(
        <Tooltip
          key="invite-tooltip"
          title={t('inviteTooltip', { defaultValue: 'Invite team members to this project' })}
        >
          <Button
            key="invite"
            className={styles.inviteButton}
            type="primary"
            icon={<UsergroupAddOutlined />}
            onClick={handleInvite}
          >
            <span className={styles.buttonLabel}>{t('invite', { defaultValue: 'Invite' })}</span>
          </Button>
        </Tooltip>
      );
    }

    if (isOwnerOrAdmin) {
      actions.push(
        <Tooltip
          key="create-task-tooltip"
          title={createTaskTooltip}
        >
          <Dropdown.Button
            key="create-task-dropdown"
            className={styles.createTaskButton}
            loading={creatingTask}
            type="primary"
            icon={<DownOutlined />}
            menu={{ items: dropdownItems }}
            trigger={['click']}
            onClick={handleCreateTask}
          >
            <EditOutlined /> <span className={styles.buttonLabel}>{createTaskLabel}</span>
          </Dropdown.Button>
        </Tooltip>
      );
    } else if (canCreateTask && !isGuest) {
      actions.push(
        <Tooltip
          key="create-task-tooltip"
          title={createTaskTooltip}
        >
          <Button
            key="create-task"
            className={styles.createTaskButton}
            loading={creatingTask}
            type="primary"
            icon={<EditOutlined />}
            onClick={handleCreateTask}
          >
            <span className={styles.buttonLabel}>{createTaskLabel}</span>
          </Button>
        </Tooltip>
      );
    }

    return (
      <Flex gap={4} align="center" className={styles.actionsContainer}>
        {actions}
      </Flex>
    );
  }, [
    // refreshLoading,
    // handleRefresh,
    isOwnerOrAdmin,
    handleSaveAsTemplate,
    handleSettingsClick,
    t,
    subscriptionLoading,
    selectedProject?.subscribed,
    selectedProject?.id,
    selectedProject?.name,
    handleSubscribe,
    isProjectManager,
    permissions.saveAsTemplate,
    permissions.members.add,
    handleInvite,
    creatingTask,
    dropdownItems,
    handleCreateTask,
    canCreateTask,
    isGuest,
    createTaskLabel,
    createTaskTooltip,
  ]);

  const pageHeaderTitle = useMemo(
    () => (
      <Flex align="center" wrap="nowrap" className={styles.titleContainer}>
        <Tooltip title={t('navigateBackTooltip', { defaultValue: 'Go back to projects list' })}>
          <ArrowLeftOutlined
            className={styles.backButton}
            style={{
              fontSize: 16,
              cursor: 'pointer',
              transition: 'all 0.2s cubic-bezier(0.645, 0.045, 0.355, 1)',
              color: isBackButtonHovered ? '#1890ff' : 'inherit',
            }}
            onMouseEnter={() => setIsBackButtonHovered(true)}
            onMouseLeave={() => setIsBackButtonHovered(false)}
            onClick={handleNavigateToProjects}
          />
        </Tooltip>
        <Tooltip title={decodeHtmlEntities(selectedProject?.name)}>
          <Typography.Title
            level={4}
            className={styles.projectTitle}
            style={{ marginBlockEnd: 0, marginInlineStart: 8 }}
          >
            {decodeHtmlEntities(selectedProject?.name)}
          </Typography.Title>
        </Tooltip>
        <div className={styles.projectAttributes}>{projectAttributes}</div>
      </Flex>
    ),
    [handleNavigateToProjects, selectedProject?.name, projectAttributes, t, isBackButtonHovered]
  );

  useEffect(() => {
    return () => {
      if (subscriptionTimeoutRef.current) {
        clearTimeout(subscriptionTimeoutRef.current);
      }
      for (const timer of importRefreshTimersRef.current.values()) {
        clearTimeout(timer);
      }
      importRefreshTimersRef.current.clear();
    };
  }, []);

  const actionControls = (
    <Flex gap={4} align="center" className={styles.actionsSection}>
      <Tooltip title={t('refreshTooltip', { defaultValue: 'Refresh project data' })}>
        <Button
          shape="circle"
          icon={<SyncOutlined spin={projectTasksFetching} />}
          onClick={handleRefresh}
        />
      </Tooltip>
      {headerActions}
    </Flex>
  );

  return (
    <>
      <div
        className={`site-page-header ${styles.headerContainer}`}
        style={{
          paddingInline: 0,
        }}
      >
        <div className={styles.headerContent}>
          <div className={styles.titleSection}>{isTaskListProfilingEnabled ? (
            <Profiler id="project-identity" onRender={recordTaskListRender}>{pageHeaderTitle}</Profiler>
          ) : pageHeaderTitle}</div>
          {isTaskListProfilingEnabled ? (
            <Profiler id="project-actions" onRender={recordTaskListRender}>{actionControls}</Profiler>
          ) : actionControls}
        </div>
      </div>
      {hasOpenedCsvImport && createPortal(<Suspense fallback={null}><ImportSourceModal
        open={isCsvImportOpen}
        onClose={() => setIsCsvImportOpen(false)}
        source={CSV_IMPORT_SOURCE}
        createTargetProject={async () => {
          if (!selectedProject?.id) {
            throw new Error('No project selected');
          }
          return selectedProject.id;
        }}
        initialProjectName={selectedProject?.name || ''}
        hideProjectSetup
        onImportStarted={(projectId) => {
          waitForImportAndRefresh(projectId);
        }}
      /></Suspense>, document.body, 'import-source-modal')}
    </>
  );
});

ProjectViewHeader.displayName = 'ProjectViewHeader';

const ProfiledProjectViewHeader = () => (
  <Profiler id="project-header" onRender={recordTaskListRender}><ProjectViewHeader /></Profiler>
);

export default isTaskListProfilingEnabled ? ProfiledProjectViewHeader : ProjectViewHeader;
