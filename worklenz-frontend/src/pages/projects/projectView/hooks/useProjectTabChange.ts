import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { setProjectView } from '@/features/project/project.slice';
import {
  parseRoadmapViewTabKey,
  parseSavedViewTabKey,
} from '@/features/projects/singleProject/saved-views/saved-view-config';
import { exitSavedView } from '@/features/projects/singleProject/saved-views/saved-views.slice';
import { setShowTaskDrawer } from '@/features/task-drawer/task-drawer.slice';
import { fetchTasksV3 } from '@/features/task-management/task-management.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { getFilteredTabItems } from '@/lib/project/project-view-constants';
import { releaseDocsEditors } from '@/pages/projects/project-view-1/docs/docs-editor-release';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type {
  IProjectSavedView,
  IRoadmapSavedView,
} from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import { hasFinanceViewPermission } from '@/utils/finance-permissions';
import { hasBusinessFeatureAccess } from '@/utils/subscription-utils';

export interface UseProjectTabChangeParams {
  projectId: string | undefined;
  activeTab: string;
  pinnedTab: string;
  setActiveTab: (key: string) => void;
  currentSession: ILocalSession | null;
  selectedProject: IProjectViewModel | null;
  canCreateTask: boolean;
  showTaskDrawer: boolean;
  savedViews: IProjectSavedView[];
  activeSavedViewId: string | null;
  roadmapViews?: IRoadmapSavedView[];
}

const NO_ROADMAP_VIEWS: IRoadmapSavedView[] = [];

export const useProjectTabChange = ({
  projectId,
  activeTab,
  pinnedTab,
  setActiveTab,
  currentSession,
  selectedProject,
  canCreateTask,
  showTaskDrawer,
  savedViews,
  activeSavedViewId,
  roadmapViews = NO_ROADMAP_VIEWS,
}: UseProjectTabChangeParams) => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { trackMixpanelEvent } = useMixpanelTracking();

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
      setActiveTab,
    ]
  );

  return handleTabChange;
};
