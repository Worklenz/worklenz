import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import {
  parseRoadmapViewTabKey,
  parseSavedViewTabKey,
} from '@/features/projects/singleProject/saved-views/saved-view-config';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { getFilteredTabItems } from '@/lib/project/project-view-constants';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type {
  IProjectSavedView,
  IRoadmapSavedView,
} from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';

export interface UseProjectViewUrlStateOptions {
  currentSession: ILocalSession | null;
  selectedProject: IProjectViewModel | null;
  canCreateTask: boolean;
  savedViews: IProjectSavedView[];
  savedViewsLoaded: boolean;
  roadmapViews?: IRoadmapSavedView[];
}

export interface ProjectViewUrlParams {
  tab: string;
  pinnedTab: string;
  taskId: string;
}

export interface UseProjectViewUrlStateResult {
  urlParams: ProjectViewUrlParams;
  activeTab: string;
  setActiveTab: React.Dispatch<React.SetStateAction<string>>;
  pinnedTab: string;
  setPinnedTab: React.Dispatch<React.SetStateAction<string>>;
  taskId: string;
  resetPinnedTabInitialized: () => void;
}

const NO_ROADMAP_VIEWS: IRoadmapSavedView[] = [];

export const useProjectViewUrlState = ({
  currentSession,
  selectedProject,
  canCreateTask,
  savedViews,
  savedViewsLoaded,
  roadmapViews = NO_ROADMAP_VIEWS,
}: UseProjectViewUrlStateOptions): UseProjectViewUrlStateResult => {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const [searchParams] = useSearchParams();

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
  const [taskId, setTaskId] = useState<string>(urlParams.taskId);
  // Track whether pinnedTab has been initialised from the URL at least once.
  // After that we own the state locally and must not let urlParams overwrite it.
  const pinnedTabInitializedRef = useRef(false);

  const resetPinnedTabInitialized = useCallback(() => {
    pinnedTabInitializedRef.current = false;
  }, []);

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
        (!roadmapTab ||
          roadmapTab.disabled ||
          !roadmapViews.some(view => view.id === requestedRoadmapViewId));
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
          navigate(
            { pathname: location.pathname, search: nextParams.toString() },
            { replace: true }
          );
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
          navigate(
            { pathname: location.pathname, search: nextParams.toString() },
            { replace: true }
          );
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
          navigate(
            { pathname: location.pathname, search: nextParams.toString() },
            { replace: true }
          );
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

  return {
    urlParams,
    activeTab,
    setActiveTab,
    pinnedTab,
    setPinnedTab,
    taskId,
    resetPinnedTabInitialized,
  };
};
