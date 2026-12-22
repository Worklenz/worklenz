import { ProjectViewPortals } from './project-view-portals';
import React, { useEffect, useState, useMemo, useCallback, useRef, startTransition } from 'react';
import { isTaskListProfilingEnabled, recordTaskListRender } from '@/components/task-list-v2/task-list-profiling';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { releaseDocsEditors } from '@/pages/projects/project-view-1/docs/docs-editor-release';
import { loadProjectMetadata, startInitialTaskListLoad } from './project-metadata-loader';

// Centralized Ant Design imports
import {
  Button,
  Checkbox,
  ConfigProvider,
  DownOutlined,
  Dropdown,
  Flex,
  SettingOutlined,
  Tabs,
  Tooltip,
  PushpinFilled,
  PlusOutlined,
  PushpinOutlined,
  message,
} from '@/shared/antd-imports';
import type { MenuProps } from '@/shared/antd-imports';
import { CrownOutlined } from '@ant-design/icons';

import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { hasBusinessFeatureAccess } from '@/utils/subscription-utils';
import { hasFinanceViewPermission } from '@/utils/finance-permissions';
import {
  getProject,
  setProjectId,
  setProjectView,
  setStatusCategoryOrder,
  clearProjectAccessForId,
} from '@/features/project/project.slice';
import { createProjectLiveHandlers } from '@/features/project/project-live-updates';
import type { IStatusCategoryOrderChangedEvent } from '@/types/project/status-category-order.types';
import {
  resetStatuses,
} from '@/features/taskAttributes/taskStatusSlice';
import { projectsApiService } from '@/api/projects/projects.api.service';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import ProjectViewHeader from './project-view-header';
import { SprintHealthBar } from '@/components/projects/sprint-health-bar/sprint-health-bar';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import { CreateIssueModal } from '@/components/projects/create-issue/create-issue-modal';
import { resetSoftwareQuickFilters } from '@/features/projects/singleProject/quick-filters/software-quick-filters.slice';
import { resetReleases } from '@/features/projects/singleProject/releases/releases.slice';
import './project-view.css';
import { resetTaskListData, restoreFilters, setTaskListProjectId, startFilterRestoration, endFilterRestoration, restoreStatusFilters } from '@/features/tasks/tasks.slice';
import { resetBoardData } from '@/features/board/board-slice';
import { resetTaskManagement, fetchTasksV3 } from '@/features/task-management/task-management.slice';
import { store } from '@/app/store';
import {
  resetGrouping,
  initGroupingFromServer,
  isGroupingType,
  GroupingType,
} from '@/features/task-management/grouping.slice';
import { resetSelection } from '@/features/task-management/selection.slice';
import { resetFields, setProjectContext } from '@/features/task-management/taskListFields.slice';
import { deselectAll } from '@/features/projects/bulkActions/bulkActionSlice';
import {
  tabItems,
  updateTabLabels,
  getFilteredTabItems,
  SOFTWARE_PRIMARY_TABS,
  DEFAULT_PRIMARY_TABS,
} from '@/lib/project/project-view-constants';
import {
  setSelectedTaskId,
  setShowTaskDrawer,
  resetTaskDrawer,
  setTargetDrawerTab,
  TaskDrawerTabKey,
} from '@/features/task-drawer/task-drawer.slice';
import { resetState as resetEnhancedKanbanState, initKanbanGroupingFromServer, IGroupBy } from '@/features/enhanced-kanban/enhanced-kanban.slice';
import { setProjectId as setInsightsProjectId } from '@/features/projects/insights/project-insights.slice';
import ProjectViewSkeleton from './project-view-skeleton';
import { ProjectSetupBanner } from '@/components/projects/project-setup-banner/project-setup-banner';
import { useTranslation } from 'react-i18next';
import alertService from '@/services/alerts/alertService';
import {
  fetchProjectData,
  setProjectId as setDrawerProjectId,
  setProjectData,
} from '@/features/project/project-drawer.slice';
import {
  openProjectSettingsModal,
  setActiveSettingsSection,
} from '@/features/project/project-settings-modal.slice';
import { useTimerInitialization } from '@/hooks/useTimerInitialization';
import { useAuthService } from '@/hooks/useAuth';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import useTaskCreationPermission from '@/hooks/useTaskCreationPermission';
import { verifyAuthentication } from '@/features/auth/authSlice';
import { setUser } from '@/features/user/userSlice';
import { projectsApi } from '@/api/projects/projects.v1.api.service';
import { setProjectMemberDefaultView } from '@/features/projects/projectsSlice';
import { decodeHtmlEntities } from '@/utils/html-entities';

// Import critical components synchronously to avoid suspense interruptions
import TaskListV2 from '@/components/task-list-v2/TaskListV2';
import { SavedViewTabLabel } from '@/components/projects/saved-views/saved-view-tab-label';
import {
  enterSavedView,
  exitSavedView,
  fetchSavedViews,
  resetSavedViews,
  selectRoadmapViews,
  selectSavedViews,
} from '@/features/projects/singleProject/saved-views/saved-views.slice';
import { fetchRoadmapLayout, resetRoadmapLayout } from '@/features/roadmap/roadmap-layout.slice';
import { RoadmapTabContext } from '@/features/roadmap/roadmap-tab-context';
import { canUseFeature } from '@/utils/subscription-utils';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { canEditRoadmapTab, RoadmapActor } from '@/utils/roadmap-layout-permissions';
import {
  isListTabKey,
  parseRoadmapViewTabKey,
  parseSavedViewTabKey,
  toRoadmapViewTabKey,
  toSavedViewTabKey,
} from '@/features/projects/singleProject/saved-views/saved-view-config';

const ProjectView = React.memo(() => {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const [searchParams, setSearchParams] = useSearchParams();
  const { projectId } = useParams();
  const { t, i18n } = useTranslation('project-view');

  // Memoized selectors to prevent unnecessary re-renders
  const selectedProject = useAppSelector(state => state.projectReducer.project);
  const projectLoading = useAppSelector(state => state.projectReducer.projectLoading);
  const showTaskDrawer = useAppSelector(state => state.taskDrawerReducer.showTaskDrawer);
  const savedViews = useAppSelector(selectSavedViews);
  const roadmapViews = useAppSelector(selectRoadmapViews);
  const savedViewsLoaded = useAppSelector(state => state.savedViewsReducer.loaded);
  const activeSavedViewId = useAppSelector(state => state.savedViewsReducer.activeViewId);

  // State to track translation loading
  const [translationsReady, setTranslationsReady] = useState(false);

  // Optimize document title updates
  useDocumentTitle(decodeHtmlEntities(selectedProject?.name) || t('projectView'));

  // Get auth service and current session
  const authService = useAuthService();
  const currentSession = useMemo(() => authService.getCurrentSession(), [authService]);
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { canCreateTask } = useTaskCreationPermission();
  const { socket } = useSocket();
  const { isProjectManager } = useProjectPermissions(projectId);
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();
  const roadmapActor = useMemo<RoadmapActor>(
    () => ({
      userId: currentSession?.id,
      isGuest: selectedProject?.is_guest === true,
      isOwnerOrAdmin,
      isProjectManager,
    }),
    [currentSession?.id, selectedProject?.is_guest, isOwnerOrAdmin, isProjectManager]
  );

  // Memoize URL params to prevent unnecessary state updates
  const urlParams = useMemo(() => {
    const filteredTabItems = getFilteredTabItems(currentSession, selectedProject, canCreateTask);
    return {
      tab: searchParams.get('tab') || filteredTabItems[0]?.key || 'tasks-list',
      pinnedTab: searchParams.get('pinned_tab') || '',
      taskId: searchParams.get('task') || '',
    };
  }, [searchParams, currentSession, selectedProject, canCreateTask]);

  const [activeTab, setActiveTab] = useState<string>(urlParams.tab);
  const [pinnedTab, setPinnedTab] = useState<string>(urlParams.pinnedTab);
  const [taskid, setTaskId] = useState<string>(urlParams.taskId);
  const [isInitialized, setIsInitialized] = useState(false);
  // Track whether pinnedTab has been initialised from the URL at least once.
  // After that we own the state locally and must not let urlParams overwrite it.
  const pinnedTabInitializedRef = useRef(false);

  // Use ref to prevent duplicate API calls and error messages
  const isLoadingRef = useRef(false);
  const initializationProjectRef = useRef<string | undefined>(undefined);
  const initializationAttemptRef = useRef(0);
  const cleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasShownErrorRef = useRef(false);

  // Initialize timer state from backend when project view loads
  useTimerInitialization();

  useEffect(() => {
    if (!socket || !projectId) {
      return;
    }

    const joinPayload = {
      type: 'join',
      id: projectId,
    };
    const leavePayload = {
      type: 'leave',
      id: projectId,
    };

    socket.emit(SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(), joinPayload);
    const handleReconnect = () => {
      socket.emit(SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(), joinPayload);
    };

    socket.on('connect', handleReconnect);

    return () => {
      socket.off('connect', handleReconnect);
      socket.emit(SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(), leavePayload);
    };
  }, [socket, projectId]);

  useEffect(() => {
    if (!socket || !projectId) return;

    const notify = (descKey: string) => () =>
      alertService.info(t('projectUpdated'), t(descKey));

    const handlePermissionChanged = (payload?: {
      project_id?: string;
      reason?: string;
      affected_user_ids?: string[];
    }) => {
      if (payload?.project_id && payload.project_id !== projectId) return;

      const affectedIds = payload?.affected_user_ids;
      const currentUserId = currentSession?.id;
      // When the server names affected users, only toast/reload for those users.
      // Missing/empty lists keep the previous behavior (treat as affecting the listener).
      const isCurrentUserAffected =
        !affectedIds?.length ||
        (!!currentUserId && affectedIds.includes(currentUserId));

      if (!isCurrentUserAffected) return;

      dispatch(clearProjectAccessForId(projectId));
      dispatch(projectsApi.util.invalidateTags([{ type: 'Projects', id: projectId }]));
      void dispatch(getProject(projectId));

      message.warning(
        t('permissionLostDesc', {
          defaultValue:
            'Your permissions on this project were updated. Reloading your view.',
        })
      );
    };

    const handleStatusCategoryOrderChanged = (payload?: IStatusCategoryOrderChangedEvent) => {
      if (
        payload?.project_id !== projectId ||
        !Array.isArray(payload.category_order) ||
        payload.category_order.length !== 3 ||
        !payload.category_order.every(categoryId => typeof categoryId === 'string')
      ) {
        return;
      }
      dispatch(setStatusCategoryOrder(payload.category_order));
      dispatch(
        projectsApi.util.updateQueryData('getProject', projectId, draft => {
          if (draft?.body) {
            draft.body.status_category_order = payload.category_order;
          }
        })
      );
    };

    // Someone saved, undid, renamed or deleted a Roadmap layout / tab: refetch both.
    const handleRoadmapLayoutChanged = (payload?: { project_id?: string; kind?: string }) => {
      if (payload?.project_id && payload.project_id !== projectId) return;
      if (!canUseFeature(currentSession, 'roadmap_layout')) return;
      if (payload?.kind !== 'view') void dispatch(fetchRoadmapLayout(projectId));
      if (payload?.kind !== 'layout') void dispatch(fetchSavedViews(projectId));
    };

    const handlers: Record<string, (...args: any[]) => void> = {
      [SocketEvents.ROADMAP_LAYOUT_CHANGED.toString()]: handleRoadmapLayoutChanged,
      // Start / end date and data changes: the toast, and the open project in the store follows,
      // so the Roadmap markers and colours update without a reload (project-live-updates.ts).
      ...createProjectLiveHandlers({ projectId, dispatch, notify }),
      [SocketEvents.PROJECT_HEALTH_CHANGE.toString()]: notify('projectHealthUpdatedDesc'),
      [SocketEvents.PROJECT_STATUS_CHANGE.toString()]: notify('projectStatusUpdatedDesc'),
      [SocketEvents.PROJECT_CATEGORY_CHANGE.toString()]: notify('projectCategoryUpdatedDesc'),
      [SocketEvents.PROJECT_PERMISSION_CHANGED.toString()]: handlePermissionChanged,
      [SocketEvents.PROJECT_STATUS_CATEGORY_ORDER_CHANGED.toString()]:
        handleStatusCategoryOrderChanged,
    };

    Object.entries(handlers).forEach(([event, handler]) => socket.on(event, handler));
    return () => {
      Object.entries(handlers).forEach(([event, handler]) => socket.off(event, handler));
    };
  }, [socket, projectId, t, dispatch, currentSession?.id]);

  // Update local state when URL params change
  useEffect(() => {
    // Validate that the tab from URL is not disabled before setting it
    const filteredTabItems = getFilteredTabItems(currentSession, selectedProject, canCreateTask);
    const requestedTab = filteredTabItems.find(item => item.key === urlParams.tab);

    // `canCreateTask` defaults to `true` until the project data loads, then may flip to
    // `false` and drop permission-gated tabs (e.g. roadmap). Wait for the project to be
    // loaded before redirecting away from an unavailable tab — otherwise the requested
    // tab renders briefly and then jumps, producing a visible URL/tab flash on load.
    const projectReady = !!selectedProject;
    const requestedSavedViewId = parseSavedViewTabKey(urlParams.tab);
    const requestedRoadmapViewId = parseRoadmapViewTabKey(urlParams.tab);

    if (requestedRoadmapViewId) {
      const roadmapTab = filteredTabItems.find(item => item.key === 'roadmap');
      const isUnavailable =
        projectReady &&
        savedViewsLoaded &&
        (!roadmapTab || roadmapTab.disabled || !roadmapViews.some(view => view.id === requestedRoadmapViewId));
      if (!isUnavailable) {
        setActiveTab(urlParams.tab);
      } else {
        // The Roadmap tab was deleted, is someone else's personal tab, or Roadmap is unavailable.
        const fallbackTab =
          (roadmapTab && !roadmapTab.disabled ? roadmapTab : undefined) ??
          filteredTabItems.find(item => !item.disabled);
        if (fallbackTab) {
          setActiveTab(fallbackTab.key);
          const nextParams = new URLSearchParams(searchParams);
          nextParams.set('tab', fallbackTab.key);
          navigate({ pathname: location.pathname, search: nextParams.toString() }, { replace: true });
        }
      }
    } else if (requestedSavedViewId) {
      const isUnavailable =
        projectReady &&
        savedViewsLoaded &&
        (isSoftwareProjectType(selectedProject?.project_type) ||
          !savedViews.some(view => view.id === requestedSavedViewId));
      if (!isUnavailable) {
        setActiveTab(urlParams.tab);
      } else {
        // The saved view was deleted (or never existed): fall back to the plain List tab.
        const fallbackTab =
          filteredTabItems.find(item => item.key === 'tasks-list' && !item.disabled) ??
          filteredTabItems.find(item => !item.disabled);
        if (fallbackTab) {
          setActiveTab(fallbackTab.key);
          const nextParams = new URLSearchParams(searchParams);
          nextParams.set('tab', fallbackTab.key);
          navigate({ pathname: location.pathname, search: nextParams.toString() }, { replace: true });
        }
      }
    } else if (projectReady && !requestedTab) {
      // Tab isn't available to this user at all — fall back to the first available tab.
      const firstAvailableTab = filteredTabItems.find(item => !item.disabled);
      if (firstAvailableTab) {
        setActiveTab(firstAvailableTab.key);
        if (searchParams.get('tab') && searchParams.get('tab') !== firstAvailableTab.key) {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.set('tab', firstAvailableTab.key);
          navigate({ pathname: location.pathname, search: nextParams.toString() }, { replace: true });
        }
      }
    } else if (requestedTab?.disabled) {
      // If tab is disabled, redirect to first available tab and show upgrade modal
      const firstAvailableTab = filteredTabItems.find(item => !item.disabled);
      if (firstAvailableTab) {
        setActiveTab(firstAvailableTab.key);
        // Show upgrade modal after a brief delay to ensure component is mounted
        setTimeout(() => {
          dispatch(toggleUpgradeModal('project_view'));
        }, 100);
      }
    } else {
      setActiveTab(urlParams.tab);
    }

    // Only initialise pinnedTab from the URL once — after that pinToDefaultTab
    // owns the state directly. Overwriting on every urlParams change causes the
    // first pin click to be silently reverted (the navigate() in pinToDefaultTab
    // triggers urlParams to recompute before the new pinnedTab state settles).
    if (!pinnedTabInitializedRef.current) {
      setPinnedTab(urlParams.pinnedTab);
      pinnedTabInitializedRef.current = true;
    }

    setTaskId(urlParams.taskId);
  }, [
    urlParams,
    currentSession,
    selectedProject,
    dispatch,
    searchParams,
    navigate,
    location.pathname,
    savedViews,
    roadmapViews,
    savedViewsLoaded,
  ]);

  // Remove translation preloading since we're using simple load-as-you-go approach
  useEffect(() => {
    updateTabLabels();
    setTranslationsReady(true);
  }, [i18n.language]);

  // Update tab labels when language changes
  useEffect(() => {
    if (translationsReady) {
      updateTabLabels();
    }
  }, [t, translationsReady]);

  // Comprehensive cleanup function for when leaving project view entirely
  const resetAllProjectData = useCallback(() => {
    dispatch(setProjectId(null));
    dispatch(resetStatuses());
    dispatch(deselectAll());
    dispatch(resetTaskListData());
    dispatch(resetBoardData());
    dispatch(resetTaskManagement());
    dispatch(resetGrouping());
    dispatch(resetSelection());
    dispatch(resetFields());
    dispatch(resetEnhancedKanbanState());
    dispatch(resetSoftwareQuickFilters());
    dispatch(resetReleases());
    dispatch(resetSavedViews());

    // Reset project insights
    dispatch(setInsightsProjectId(''));

    // Reset task drawer completely
    dispatch(resetTaskDrawer());
  }, [dispatch]);

  // Effect for handling component unmount (leaving project view entirely)
  useEffect(() => {
    if (cleanupTimerRef.current) {
      clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }
    return () => {
      // Strict Mode immediately re-runs this effect; defer cleanup so that its
      // simulated unmount does not reset an initialization already in flight.
      cleanupTimerRef.current = setTimeout(() => {
        initializationProjectRef.current = undefined;
        initializationAttemptRef.current += 1;
        resetAllProjectData();
      }, 0);
    };
  }, [resetAllProjectData]);

  // Effect for handling route changes (when navigating away from project view)
  useEffect(() => {
    const currentPath = location.pathname;

    // If we're not on a project view path, clean up
    if (!currentPath.includes('/worklenz/projects/') || currentPath === '/worklenz/projects') {
      resetAllProjectData();
    }
  }, [location.pathname, resetAllProjectData]);

  // Reset initialization when project changes - must run first
  useEffect(() => {
    if (initializationProjectRef.current === projectId) return;
    initializationProjectRef.current = projectId;
    initializationAttemptRef.current += 1;
    setIsInitialized(false);
    isLoadingRef.current = false;
    hasShownErrorRef.current = false;
    // Allow pinnedTab to be re-read from the URL for the new project
    pinnedTabInitializedRef.current = false;
  }, [projectId]);

  // Optimized project data loading with better error handling and performance tracking
  useEffect(() => {
    if (projectId && !isInitialized && !isLoadingRef.current) {
      const loadProjectData = async () => {
        // Prevent duplicate calls
        if (isLoadingRef.current) {
          return;
        }
        const currentAttempt = ++initializationAttemptRef.current;
        isLoadingRef.current = true;
        performance.mark('worklenz-project-view-start');

        try {
          // Clean up previous project data before loading new project
          dispatch(resetTaskListData());
          dispatch(resetBoardData());
          dispatch(resetTaskManagement());
          dispatch(resetEnhancedKanbanState());
          dispatch(resetSoftwareQuickFilters());
          dispatch(resetReleases());
          dispatch(resetSavedViews());
          dispatch(deselectAll());

          // Load new project data
          dispatch(setProjectId(projectId));
          dispatch(setTaskListProjectId(projectId));

          // Set project context for field visibility
          dispatch(setProjectContext(projectId));
          dispatch(fetchSavedViews(projectId));
          dispatch(resetRoadmapLayout());
          if (canUseFeature(currentSession, 'roadmap_layout')) {
            dispatch(fetchRoadmapLayout(projectId));
          }

          const requestedTab = searchParams.get('tab') || 'tasks-list';
          const shouldPreloadTaskList =
            isListTabKey(requestedTab) || requestedTab === 'backlog';

          // Block filter persistence until the new project's saved filters are restored,
          // otherwise useFilterPersistence can write the previous project's filters under
          // this project's storage key.
          if (shouldPreloadTaskList) {
            dispatch(startFilterRestoration());
          }

          const [projectResult] = await loadProjectMetadata(
            dispatch, projectId, shouldPreloadTaskList, requestedTab === 'backlog'
          );

          if (
            initializationProjectRef.current !== projectId ||
            initializationAttemptRef.current !== currentAttempt
          ) {
            return;
          }

          // Check if project fetch was rejected (access denied or not found)
          if (projectResult.status === 'rejected') {
            // Redirect to projects list
            navigate('/worklenz/projects');
            return;
          }

          // Check if project fetch was fulfilled
          if (projectResult.status === 'fulfilled') {
            const result = projectResult.value as any;

            // Check if the Redux action was rejected (type ends with '/rejected')
            if (result.type && result.type.includes('/rejected')) {
              const payload = result.payload;

              // Check if it's a 403 error (access denied)
              if (payload?.statusCode === 403) {
                // Access denied (user doesn't have access to the project)
                // Note: Backend now handles team switching automatically, so if we get 403,
                // it means the user truly doesn't have access
                if (!hasShownErrorRef.current) {
                  hasShownErrorRef.current = true;
                  message.error(
                    payload?.message ||
                      t('You do not have permission to access this project', {
                        defaultValue: 'You do not have permission to access this project',
                      })
                  );
                }
                navigate('/worklenz/projects');
                return;
              }

              // For other errors, also redirect
              if (!hasShownErrorRef.current) {
                hasShownErrorRef.current = true;
                message.error(
                  t('Failed to load project', {
                    defaultValue: 'Failed to load project',
                  })
                );
              }
              navigate('/worklenz/projects');
              return;
            }

            // Check if project data is missing
            if (!result.payload) {
              navigate('/worklenz/projects');
              return;
            }

            const projectData = result.payload as any;
            const taskListGroupBy: GroupingType = isGroupingType(projectData?.task_list_group_by)
              ? projectData.task_list_group_by
              : 'status';

            const boardGroupBy: GroupingType = isGroupingType(projectData?.board_group_by)
              ? projectData.board_group_by
              : 'status';

            dispatch(initGroupingFromServer({ grouping: taskListGroupBy, projectId }));
            dispatch(initKanbanGroupingFromServer({ groupBy: boardGroupBy as IGroupBy, projectId }));

            if (shouldPreloadTaskList) {
              // Selected filter entities are ready; unselected pickers may still
              // load in the background. Restore IDs before starting the task request.
              dispatch(restoreFilters());
              const availableStatuses = store.getState().taskStatusReducer?.status || [];
              if (availableStatuses.length > 0) {
                dispatch(restoreStatusFilters(availableStatuses));
              } else {
                dispatch(endFilterRestoration());
              }

              // Prepare the shell during task I/O instead of initializing every
              // header/filter control only after the response has arrived.
              await startInitialTaskListLoad(dispatch, {
                projectId,
                tab: requestedTab,
                hasTaskDeepLink: Boolean(searchParams.get('task')),
                onShellReady: () => startTransition(() => setIsInitialized(true)),
              });
              if (
            initializationProjectRef.current !== projectId ||
            initializationAttemptRef.current !== currentAttempt
          ) {
            return;
          }
            }
          }

          setIsInitialized(true);

          // Refresh the session in the background so it never blocks first render.
          // The backend may have switched teams to grant project access; when the team
          // changes, reload so every component picks up the new team context.
          const currentTeamId = currentSession?.team_id;
          dispatch(verifyAuthentication())
            .unwrap()
            .then(authResult => {
              if (!authResult.authenticated) return;
              dispatch(setUser(authResult.user));
              authService.setCurrentSession(authResult.user);
              const newTeamId = authResult.user?.team_id;
              if (currentTeamId && newTeamId && currentTeamId !== newTeamId) {
                window.location.reload();
              }
            })
            .catch(authError => {
              console.error('Failed to refresh session:', authError);
            });
        } catch (error) {
          console.error('Error loading project data:', error);
          navigate('/worklenz/projects');
        } finally {
          if (
            initializationProjectRef.current === projectId &&
            initializationAttemptRef.current === currentAttempt
          ) {
            isLoadingRef.current = false;
          }
        }
      };

      loadProjectData();
    }
  }, [dispatch, projectId, isInitialized, navigate, t, searchParams]);

  // Effect for handling task drawer opening from URL params
  useEffect(() => {
    if (taskid && isInitialized) {
      dispatch(setSelectedTaskId(taskid));
      dispatch(setShowTaskDrawer(true));

      // Apply drawer tab deep-link when the task id changes (e.g. drawer_tab=timeLog).
      // Do not depend on searchParams broadly — that would re-force the tab on unrelated URL updates.
      const drawerTab = searchParams.get('drawer_tab');
      if (
        drawerTab === 'info' ||
        drawerTab === 'timeLog' ||
        drawerTab === 'activityLog'
      ) {
        dispatch(setTargetDrawerTab(drawerTab as TaskDrawerTabKey));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally omit searchParams
  }, [dispatch, taskid, isInitialized]);

  // Optimized pin tab function with better error handling
  const pinToDefaultTab = useCallback(
    async (itemKey: string) => {
      if (!itemKey || !projectId) return;

      try {
        const defaultView = itemKey === 'tasks-list' ? 'TASK_LIST' : 'BOARD';
        const res = await projectsApiService.updateDefaultTab({
          project_id: projectId,
          default_view: defaultView,
        });

        if (res.done) {
          // Keep local state and URL in sync immediately after pinning.
          setPinnedTab(itemKey);

          navigate(
            {
              pathname: location.pathname,
              search: new URLSearchParams({
                tab: activeTab,
                pinned_tab: itemKey,
                ...(taskid ? { task: taskid } : {}),
              }).toString(),
            },
            { replace: true }
          );

          tabItems.forEach(item => {
            item.isPinned = item.key === itemKey;
          });

          dispatch(
            setProjectMemberDefaultView({
              projectId,
              defaultView,
            })
          );
          dispatch(projectsApi.util.invalidateTags([{ type: 'Projects', id: 'LIST' }]));
        }
      } catch (error) {
        console.error('Error updating default tab:', error);
      }
    },
    [activeTab, dispatch, location.pathname, navigate, projectId, taskid]
  );

  // Optimized tab change handler
  const handleTabChange = useCallback(
    (key: string) => {
      // Find the tab item to check if it's disabled
      const filteredTabItems = getFilteredTabItems(currentSession, selectedProject, canCreateTask);
      const targetSavedViewId = parseSavedViewTabKey(key);
      const targetRoadmapViewId = parseRoadmapViewTabKey(key);
      const tabItem = targetSavedViewId
        ? filteredTabItems.find(item => item.key === 'tasks-list')
        : targetRoadmapViewId
          ? filteredTabItems.find(item => item.key === 'roadmap')
          : filteredTabItems.find(item => item.key === key);

      if (
        !tabItem ||
        (targetSavedViewId && !savedViews.some(view => view.id === targetSavedViewId)) ||
        (targetRoadmapViewId && !roadmapViews.some(view => view.id === targetRoadmapViewId))
      ) {
        return;
      }

      // If tab is disabled, open upgrade modal instead of navigating
      // (Finance is never disabled here — its business-plan gating is
      // handled in-page by ProjectViewFinance's blurred preview.)
      if (tabItem?.disabled) {
        dispatch(toggleUpgradeModal('project_view'));
        return;
      }

      if (activeTab === 'docs' && key !== 'docs') releaseDocsEditors();

      // Track finance tab clicks
      if (key === 'finance') {
        const hasBusinessAccess = hasBusinessFeatureAccess(currentSession);
        const hasFinanceAccess = hasFinanceViewPermission(currentSession, selectedProject);

        trackMixpanelEvent('finance_tab_clicked', {
          source: 'project_view_header',
          project_id: projectId,
          project_name: selectedProject?.name,
          user_type: currentSession?.subscription_type?.toLowerCase(),
          has_business_access: hasBusinessAccess,
          has_finance_permission: hasFinanceAccess,
          is_admin: currentSession?.is_admin || currentSession?.owner,
          tab_disabled: tabItem?.disabled || false,
        });
      }

      // The task drawer is rendered via a portal outside the Tabs tree, so it
      // never unmounts on tab switch — close it explicitly to keep it in sync
      // with the tab/URL change below (mirrors closeTaskDrawerOnOutsideClick
      // in PlannerScheduleView.tsx).
      if (showTaskDrawer) {
        dispatch(setShowTaskDrawer(false));
      }

      // Restore the List tab's own filters before it fetches, so it never loads with a view's filters.
      if (activeSavedViewId && !targetSavedViewId && projectId) {
        dispatch(exitSavedView({ projectId, refetch: key === 'tasks-list' }));
      } else if (key === 'tasks-list' && activeTab !== 'tasks-list' && projectId) {
        dispatch(fetchTasksV3(projectId));
      }

      setActiveTab(key);
      dispatch(setProjectView(key === 'board' ? 'kanban' : 'list'));

      // Use replace for better performance and history management
      navigate(
        {
          pathname: location.pathname,
          search: new URLSearchParams({
            tab: key,
            pinned_tab: pinnedTab,
          }).toString(),
        },
        { replace: true }
      );
    },
    [
      dispatch,
      location.pathname,
      navigate,
      pinnedTab,
      currentSession,
      selectedProject,
      projectId,
      trackMixpanelEvent,
      canCreateTask,
      showTaskDrawer,
      activeTab,
      savedViews,
      roadmapViews,
      activeSavedViewId,
    ]
  );

  // Keep the applied filters in step with the open tab, including tabs opened from a URL.
  useEffect(() => {
    if (!isInitialized || !projectId) return;
    const viewId = parseSavedViewTabKey(activeTab);
    if (viewId) {
      if (viewId !== activeSavedViewId && savedViews.some(view => view.id === viewId)) {
        dispatch(enterSavedView({ projectId, viewId }));
      }
    } else if (activeSavedViewId) {
      dispatch(exitSavedView({ projectId, refetch: activeTab === 'tasks-list' }));
    }
  }, [activeTab, activeSavedViewId, savedViews, isInitialized, projectId, dispatch]);

  const handleSavedViewDeleted = useCallback(
    (viewId: string) => {
      if (activeTab === toSavedViewTabKey(viewId)) handleTabChange('tasks-list');
    },
    [activeTab, handleTabChange]
  );

  // Deleting the open Roadmap tab falls back to the built-in Roadmap tab.
  const handleRoadmapViewDeleted = useCallback(
    (viewId: string) => {
      if (activeTab === toRoadmapViewTabKey(viewId)) handleTabChange('roadmap');
    },
    [activeTab, handleTabChange]
  );

  const isSoftwareProject = isSoftwareProjectType(selectedProject?.project_type);
  const primaryTabKeys = isSoftwareProject ? SOFTWARE_PRIMARY_TABS : DEFAULT_PRIMARY_TABS;

  // Overflow ("More") tabs the user chose to show in the header, remembered per project.
  const [headerPinnedTabs, setHeaderPinnedTabs] = useState<string[]>([]);

  useEffect(() => {
    setHeaderPinnedTabs(projectId ? readHeaderPinnedTabs(projectId) : []);
  }, [projectId]);

  const toggleHeaderPinnedTab = useCallback(
    (key: string, pinned: boolean) => {
      if (!projectId) return;
      setHeaderPinnedTabs(previous => {
        const next = pinned
          ? Array.from(new Set([...previous, key]))
          : previous.filter(tabKey => tabKey !== key);
        writeHeaderPinnedTabs(projectId, next);
        return next;
      });
    },
    [projectId]
  );

  // Memoized tab menu items with enhanced styling
  const tabMenuItems = useMemo(() => {
    // Only render tabs when translations are ready
    if (!translationsReady) {
      return [];
    }

    const filteredTabItems = getFilteredTabItems(currentSession, selectedProject, canCreateTask);
    const visibleTabItems = filteredTabItems.filter(
      item =>
        primaryTabKeys.includes(item.key) ||
        headerPinnedTabs.includes(item.key) ||
        item.key === activeTab
    );

    const menuItems = visibleTabItems.map(item => {
      const premiumTabs = ['finance', 'project-insights-member-overview', 'roadmap', 'workload'];
      const isPremiumTab = premiumTabs.includes(item.key);

      return {
        key: item.key,
        disabled: false, // Never disable at Ant Design level - we handle clicks manually
        label: (
          <Tooltip title={item.disabled ? item.disabledReason : undefined} placement="bottom">
            <Flex
              align="center"
              gap={6}
              style={{
                color: 'inherit', // Always use normal color
                opacity: 1, // Always full opacity
                cursor: 'pointer',
              }}
            >
              <span style={{ fontWeight: 500, fontSize: '13px' }}>{item.label}</span>
              {item.disabled && (
                <CrownOutlined style={{ fontSize: '14px', color: '#faad14', marginLeft: '4px' }} />
              )}
              {!isSoftwareProject &&
                (item.key === 'tasks-list' || item.key === 'board') &&
                !item.disabled && (
                <ConfigProvider wave={{ disabled: true }}>
                  <Button
                    className="borderless-icon-btn"
                    size="small"
                    type="text"
                    style={{
                      backgroundColor: 'transparent',
                      border: 'none',
                      boxShadow: 'none',
                      padding: '2px',
                      minWidth: 'auto',
                      height: 'auto',
                      lineHeight: 1,
                    }}
                    icon={
                      item.key === pinnedTab ? (
                        <PushpinFilled
                          style={{
                            fontSize: '12px',
                            color: 'currentColor',
                            transform: 'rotate(-45deg)',
                            transition: 'all 0.3s ease',
                          }}
                        />
                      ) : (
                        <PushpinOutlined
                          style={{
                            fontSize: '12px',
                            color: 'currentColor',
                            transition: 'all 0.3s ease',
                          }}
                        />
                      )
                    }
                    onClick={e => {
                      e.stopPropagation();
                      pinToDefaultTab(item.key);
                    }}
                    title={item.key === pinnedTab ? t('unpinTab') : t('pinTab')}
                  />
                </ConfigProvider>
              )}
            </Flex>
          </Tooltip>
        ),
        children: item.element,
      };
    });

    // Roadmap tabs sit right after the built-in Roadmap tab.
    const roadmapTab = filteredTabItems.find(item => item.key === 'roadmap');
    let withRoadmapViews = menuItems;
    if (!isSoftwareProject && projectId && roadmapTab && !roadmapTab.disabled && roadmapViews.length) {
      const roadmapViewItems = roadmapViews.map(view => {
        const key = toRoadmapViewTabKey(view.id);
        return {
          key,
          disabled: false,
          label: (
            <SavedViewTabLabel
              view={view}
              projectId={projectId}
              isActive={activeTab === key}
              canEdit={canEditRoadmapTab(roadmapActor, view)}
              onDeleted={handleRoadmapViewDeleted}
            />
          ),
          children: (
            <RoadmapTabContext.Provider value={view.id}>{roadmapTab.element}</RoadmapTabContext.Provider>
          ),
        };
      });
      const roadmapIndex = menuItems.findIndex(item => item.key === 'roadmap');
      withRoadmapViews =
        roadmapIndex === -1
          ? menuItems
          : [
              ...menuItems.slice(0, roadmapIndex + 1),
              ...roadmapViewItems,
              ...menuItems.slice(roadmapIndex + 1),
            ];
    }

    const listTab = filteredTabItems.find(item => item.key === 'tasks-list');
    if (isSoftwareProject || !projectId || !listTab || listTab.disabled) {
      return withRoadmapViews;
    }

    const canEditSavedViews = selectedProject?.is_guest !== true;
    // Saved views live in the "More" dropdown; they only get a tab while open or pinned to the header.
    const visibleSavedViews = savedViews.filter(view => {
      const key = toSavedViewTabKey(view.id);
      return key === activeTab || headerPinnedTabs.includes(key);
    });
    const savedViewItems = visibleSavedViews.map(view => {
      const key = toSavedViewTabKey(view.id);
      return {
        key,
        disabled: false,
        label: (
          <SavedViewTabLabel
            view={view}
            projectId={projectId}
            isActive={activeTab === key}
            canEdit={canEditSavedViews}
            onDeleted={handleSavedViewDeleted}
          />
        ),
        children: <TaskListV2 />,
      };
    });

    return [...withRoadmapViews, ...savedViewItems];
  }, [
    savedViews,
    roadmapViews,
    roadmapActor,
    handleRoadmapViewDeleted,
    projectId,
    handleSavedViewDeleted,
    pinnedTab,
    pinToDefaultTab,
    t,
    translationsReady,
    currentSession,
    selectedProject,
    canCreateTask,
    isSoftwareProject,
    primaryTabKeys,
    activeTab,
    headerPinnedTabs,
  ]);

  const handleOpenProjectSettings = useCallback(() => {
    if (!selectedProject?.id) return;
    dispatch(setDrawerProjectId(selectedProject.id));
    dispatch(fetchProjectData(selectedProject.id))
      .unwrap()
      .catch(() => dispatch(setProjectData(selectedProject)))
      .finally(() => dispatch(openProjectSettingsModal()));
  }, [dispatch, selectedProject]);

  const moreTabsMenu = useMemo<MenuProps | null>(() => {
    if (!translationsReady) return null;

    const listTab = getFilteredTabItems(currentSession, selectedProject, canCreateTask).find(
      item => item.key === 'tasks-list'
    );
    const savedViewTabs =
      !isSoftwareProject && listTab && !listTab.disabled
        ? savedViews.map(view => ({ key: toSavedViewTabKey(view.id), name: view.name }))
        : [];

    const overflowTabs = getFilteredTabItems(currentSession, selectedProject, canCreateTask).filter(
      item => !primaryTabKeys.includes(item.key)
    );
    // Regular projects already expose settings in the header, so no "More" dropdown
    // is needed when nothing overflows.
    if (!isSoftwareProject && overflowTabs.length === 0 && savedViewTabs.length === 0) return null;
    const isGuest = selectedProject?.is_guest === true;
    const items: MenuProps['items'] = overflowTabs.map(item => {
      const isPinnedToHeader = headerPinnedTabs.includes(item.key);
      return {
        key: item.key,
        label: (
          <Flex align="center" gap={8}>
            <Tooltip
              title={
                isPinnedToHeader
                  ? t('unpinTabFromHeader', { defaultValue: 'Remove from header' })
                  : t('pinTabToHeader', { defaultValue: 'Show in header' })
              }
              placement="left"
            >
              {/* Toggling the checkbox must not also navigate to the tab or close the menu */}
              <span onClick={e => e.stopPropagation()}>
                <Checkbox
                  checked={isPinnedToHeader}
                  onChange={e => toggleHeaderPinnedTab(item.key, e.target.checked)}
                />
              </span>
            </Tooltip>
            {item.label}
            {item.disabled && <CrownOutlined style={{ fontSize: 12, color: '#faad14' }} />}
          </Flex>
        ),
      };
    });
    if (savedViewTabs.length) {
      if (items.length) items.push({ type: 'divider' });
      items.push({
        type: 'group',
        key: '__saved_views__',
        label: t('savedViews', { defaultValue: 'Saved views' }),
        children: savedViewTabs.map(({ key, name }) => {
          const isPinnedToHeader = headerPinnedTabs.includes(key);
          return {
            key,
            label: (
              <Flex align="center" gap={8}>
                <Tooltip
                  title={
                    isPinnedToHeader
                      ? t('unpinTabFromHeader', { defaultValue: 'Remove from header' })
                      : t('pinTabToHeader', { defaultValue: 'Show in header' })
                  }
                  placement="left"
                >
                  <span onClick={e => e.stopPropagation()}>
                    <Checkbox
                      checked={isPinnedToHeader}
                      onChange={e => toggleHeaderPinnedTab(key, e.target.checked)}
                    />
                  </span>
                </Tooltip>
                {name}
              </Flex>
            ),
          };
        }),
      });
    }
    if (isSoftwareProject && !isGuest) {
      if (items.length) items.push({ type: 'divider' });
      items.push({
        key: PROJECT_SETTINGS_MENU_KEY,
        icon: <SettingOutlined />,
        label: t('projectSettings', { defaultValue: 'Project settings' }),
      });
    }

    return {
      items,
      selectable: true,
      selectedKeys:
        overflowTabs.some(item => item.key === activeTab) ||
        savedViewTabs.some(view => view.key === activeTab)
          ? [activeTab]
          : [],
      onClick: ({ key }) => {
        if (key === PROJECT_SETTINGS_MENU_KEY) {
          handleOpenProjectSettings();
          return;
        }
        handleTabChange(key);
      },
    };
  }, [
    activeTab,
    canCreateTask,
    currentSession,
    handleOpenProjectSettings,
    handleTabChange,
    headerPinnedTabs,
    isSoftwareProject,
    primaryTabKeys,
    savedViews,
    selectedProject,
    t,
    toggleHeaderPinnedTab,
    translationsReady,
  ]);

  // Open the project settings modal on arrival when asked to via `open_settings=1`
  // (e.g. "Customize before creating" from a route that doesn't mount
  // <ProjectSettingsModal/> itself, like the navbar's global QuickActionButton).
  // Reuses the project data this page already fetched, mirroring the same
  // fallback project-view-header.tsx's own "Settings" button uses on a fetch
  // failure, instead of firing a second fetch for data already in hand.
  useEffect(() => {
    if (!projectId || searchParams.get('open_settings') !== '1') return;
    if (!selectedProject || selectedProject.id !== projectId) return;

    dispatch(setDrawerProjectId(projectId));
    dispatch(setProjectData(selectedProject));
    // Optional deep link to a section, e.g. coming back from the GitHub install.
    if (searchParams.get('settings_section') === 'integrations') {
      dispatch(setActiveSettingsSection('integrations'));
    }
    dispatch(openProjectSettingsModal());

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('open_settings');
    nextParams.delete('settings_section');
    setSearchParams(nextParams, { replace: true });
  }, [projectId, searchParams, selectedProject, dispatch, setSearchParams]);

  // Show skeleton while project is being fetched or translations are loading
  if (projectLoading || !isInitialized || !translationsReady) {
    return <ProjectViewSkeleton />;
  }

  // Detect first-visit via `new_project=1` query param
  const isNewProject = searchParams.get('new_project') === '1';

  return (
    <div style={{ marginBlockEnd: 12, minHeight: '80vh' }}>
      <ProjectViewHeader />

      {/* One-time setup banner for newly created projects */}
      {isNewProject && projectId && (
        <ProjectSetupBanner projectId={projectId} />
      )}

      {projectId && isSoftwareProjectType(selectedProject?.project_type) && (
        <>
          <SprintHealthBar projectId={projectId} />
          <CreateIssueModal projectId={projectId} />
        </>
      )}

      <Tabs
        className={`project-view-tabs${isSoftwareProject ? '' : ' project-view-tabs--inline-add'}`}
        activeKey={activeTab}
        onChange={handleTabChange}
        items={tabMenuItems}
        tabBarExtraContent={
          moreTabsMenu
            ? {
                right: isSoftwareProject ? (
                  <Dropdown menu={moreTabsMenu} trigger={['click']} placement="bottomRight">
                    <Button type="text" size="small" aria-haspopup="menu">
                      <Flex align="center" gap={4}>
                        <span style={{ fontWeight: 500, fontSize: '13px' }}>
                          {t('moreTabs', { defaultValue: 'More' })}
                        </span>
                        <DownOutlined style={{ fontSize: 10 }} />
                      </Flex>
                    </Button>
                  </Dropdown>
                ) : (
                  // Regular projects get a "+" right after the last header tab (see project-view.css).
                  // The tooltip wraps the dropdown so that Escape can return focus to the button.
                  <Tooltip title={t('moreTabs', { defaultValue: 'More' })}>
                    <span style={{ marginInlineStart: 16 }}>
                      <Dropdown
                        menu={moreTabsMenu}
                        trigger={['click']}
                        placement="bottomLeft"
                        autoFocus
                      >
                        <Button
                          type="text"
                          size="small"
                          icon={<PlusOutlined />}
                          aria-haspopup="menu"
                          aria-label={t('moreTabs', { defaultValue: 'More' })}
                        />
                      </Dropdown>
                    </span>
                  </Tooltip>
                ),
              }
            : undefined
        }
        // Tabs that do not fit (Roadmap tabs add more of them) collapse into a "More" menu.
        more={{
          icon: (
            <Flex align="center" gap={4} aria-label={t('moreTabs', { defaultValue: 'More' })}>
              <span style={{ fontWeight: 500, fontSize: '13px' }}>
                {t('moreTabs', { defaultValue: 'More' })}
              </span>
              <DownOutlined style={{ fontSize: 10 }} />
            </Flex>
          ),
        }}
        destroyOnHidden={true}
        animated={{
          inkBar: true,
          tabPane: false,
        }}
        size="small"
      />

      {isTaskListProfilingEnabled ? (
        <React.Profiler id="project-portals" onRender={recordTaskListRender}><ProjectViewPortals /></React.Profiler>
      ) : <ProjectViewPortals />}
    </div>
  );
});

ProjectView.displayName = 'ProjectView';

const PROJECT_SETTINGS_MENU_KEY = '__project_settings__';

const headerPinnedTabsStorageKey = (projectId: string) => `worklenz.headerPinnedTabs.${projectId}`;

const readHeaderPinnedTabs = (projectId: string): string[] => {
  try {
    const stored = JSON.parse(localStorage.getItem(headerPinnedTabsStorageKey(projectId)) || '[]');
    return Array.isArray(stored) ? stored.filter(key => typeof key === 'string') : [];
  } catch {
    return [];
  }
};

const writeHeaderPinnedTabs = (projectId: string, tabKeys: string[]) => {
  try {
    localStorage.setItem(headerPinnedTabsStorageKey(projectId), JSON.stringify(tabKeys));
  } catch {
    // Storage can be unavailable (private mode / quota); pinning then lasts for this session only.
  }
};

const ProfiledProjectView = () => (
  <React.Profiler id="project-view" onRender={recordTaskListRender}><ProjectView /></React.Profiler>
);

export default isTaskListProfilingEnabled ? ProfiledProjectView : ProjectView;
