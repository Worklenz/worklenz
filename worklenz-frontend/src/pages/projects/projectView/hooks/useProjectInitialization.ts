import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { store } from '@/app/store';
import { verifyAuthentication } from '@/features/auth/authSlice';
import { resetBoardData } from '@/features/board/board-slice';
import {
  IGroupBy,
  initKanbanGroupingFromServer,
  resetState as resetEnhancedKanbanState,
} from '@/features/enhanced-kanban/enhanced-kanban.slice';
import { setProjectId } from '@/features/project/project.slice';
import { deselectAll } from '@/features/projects/bulkActions/bulkActionSlice';
import { setProjectId as setInsightsProjectId } from '@/features/projects/insights/project-insights.slice';
import { resetSoftwareQuickFilters } from '@/features/projects/singleProject/quick-filters/software-quick-filters.slice';
import { resetReleases } from '@/features/projects/singleProject/releases/releases.slice';
import { isListTabKey } from '@/features/projects/singleProject/saved-views/saved-view-config';
import {
  fetchSavedViews,
  resetSavedViews,
} from '@/features/projects/singleProject/saved-views/saved-views.slice';
import { fetchRoadmapLayout, resetRoadmapLayout } from '@/features/roadmap/roadmap-layout.slice';
import { resetTaskDrawer } from '@/features/task-drawer/task-drawer.slice';
import { resetStatuses } from '@/features/taskAttributes/taskStatusSlice';
import { initGroupingFromServer, resetGrouping } from '@/features/task-management/grouping.slice';
import { resetSelection } from '@/features/task-management/selection.slice';
import { resetTaskManagement } from '@/features/task-management/task-management.slice';
import { resetFields, setProjectContext } from '@/features/task-management/taskListFields.slice';
import {
  endFilterRestoration,
  resetTaskListData,
  restoreFilters,
  restoreStatusFilters,
  setTaskListProjectId,
  startFilterRestoration,
} from '@/features/tasks/tasks.slice';
import { setUser } from '@/features/user/userSlice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import type { useAuthService } from '@/hooks/useAuth';
import { message } from '@/shared/antd-imports';
import type { ILocalSession } from '@/types/auth/local-session.types';
import { canUseFeature } from '@/utils/subscription-utils';

import { loadProjectMetadata, startInitialTaskListLoad } from '../utils/project-metadata-loader';
import { classifyProjectLoadResult, resolveProjectGroupBy } from '../utils/projectLoadResult';

export interface UseProjectInitializationOptions {
  projectId: string | undefined;
  currentSession: ILocalSession | null;
  authService: Pick<ReturnType<typeof useAuthService>, 'setCurrentSession'>;
  resetPinnedTabInitialized: () => void;
}

export const useProjectInitialization = ({
  projectId,
  currentSession,
  authService,
  resetPinnedTabInitialized,
}: UseProjectInitializationOptions): boolean => {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const [searchParams] = useSearchParams();
  const { t } = useTranslation('project-view');

  const [isInitialized, setIsInitialized] = useState(false);

  // Use ref to prevent duplicate API calls and error messages
  const isLoadingRef = useRef(false);
  const initializationProjectRef = useRef<string | undefined>(undefined);
  const initializationAttemptRef = useRef(0);
  const cleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasShownErrorRef = useRef(false);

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
    resetPinnedTabInitialized();
  }, [projectId, resetPinnedTabInitialized]);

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
          const shouldPreloadTaskList = isListTabKey(requestedTab) || requestedTab === 'backlog';

          // Block filter persistence until the new project's saved filters are restored,
          // otherwise useFilterPersistence can write the previous project's filters under
          // this project's storage key.
          if (shouldPreloadTaskList) {
            dispatch(startFilterRestoration());
          }

          const [projectResult] = await loadProjectMetadata(
            dispatch,
            projectId,
            shouldPreloadTaskList,
            requestedTab === 'backlog'
          );

          if (
            initializationProjectRef.current !== projectId ||
            initializationAttemptRef.current !== currentAttempt
          ) {
            return;
          }

          const classification = classifyProjectLoadResult(projectResult);

          if (classification.kind === 'redirect') {
            if (classification.error === 'forbidden') {
              // Access denied (user doesn't have access to the project)
              // Note: Backend now handles team switching automatically, so if we get 403,
              // it means the user truly doesn't have access
              if (!hasShownErrorRef.current) {
                hasShownErrorRef.current = true;
                message.error(
                  classification.serverMessage ||
                    t('You do not have permission to access this project', {
                      defaultValue: 'You do not have permission to access this project',
                    })
                );
              }
            } else if (classification.error === 'failed') {
              // For other errors, also redirect
              if (!hasShownErrorRef.current) {
                hasShownErrorRef.current = true;
                message.error(
                  t('Failed to load project', {
                    defaultValue: 'Failed to load project',
                  })
                );
              }
            }
            navigate('/worklenz/projects');
            return;
          }

          const { taskListGroupBy, boardGroupBy } = resolveProjectGroupBy(classification.project);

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

  return isInitialized;
};
