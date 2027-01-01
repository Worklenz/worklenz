import React, { memo, useCallback, useEffect, useMemo } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';

import { ProjectSettingsModal } from '@/components/projects/project-settings-modal/ProjectSettingsModal';
import HomeLeftSidebar, { HomeView } from './home-left-sidebar/HomeLeftSidebar';

import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useNavPreferences } from '@/features/navigation/useNavPreferences';
import { useTaskSocketHandlers } from '@/hooks/useTaskSocketHandlers';

import { fetchProjectStatuses } from '@/features/projects/lookups/projectStatuses/projectStatusesSlice';
import { fetchProjectCategories } from '@/features/projects/lookups/projectCategories/projectCategoriesSlice';
import { fetchProjectHealth } from '@/features/projects/lookups/projectHealth/projectHealthSlice';
import { fetchProjects } from '@/features/home-page/home-page.slice';

const HOME_BASE_PATH = '/worklenz/home';

const TaskDrawer = React.lazy(() => import('@/components/task-drawer/task-drawer'));
const SurveyPromptModal = React.lazy(() =>
  import('@/components/survey/SurveyPromptModal').then(m => ({ default: m.SurveyPromptModal }))
);

// Shell for the Home section: left rail, drawers/portals that must survive
// navigation between sub-views, and the section-wide lookups fetch. Each
// sub-view (Overview, My Tasks, Calendar, ...) is a routed child rendered
// through <Outlet/> rather than a locally-switched component, so every view
// gets its own URL (see main-routes.tsx).
const HomeLayout = memo(() => {
  const dispatch = useAppDispatch();
  const location = useLocation();
  const navigate = useNavigate();
  const { resolved: homeNavResolved } = useNavPreferences('home');

  useDocumentTitle('Home');

  useEffect(() => {
    const preloadTaskDrawer = async () => {
      try {
        await import('@/components/task-drawer/task-drawer');
      } catch (error) {
        console.warn('Failed to preload TaskDrawer:', error);
      }
    };
    preloadTaskDrawer();
  }, []);

  const fetchLookups = useCallback(async () => {
    const fetchPromises = [
      dispatch(fetchProjectHealth()),
      dispatch(fetchProjectCategories()),
      dispatch(fetchProjectStatuses()),
      dispatch(fetchProjects()),
    ].filter(Boolean);
    await Promise.all(fetchPromises);
  }, [dispatch]);

  useEffect(() => {
    fetchLookups();
  }, [fetchLookups]);

  const activeView = useMemo(() => {
    const rest = location.pathname.startsWith(HOME_BASE_PATH)
      ? location.pathname.slice(HOME_BASE_PATH.length).replace(/^\//, '')
      : '';
    return (rest || homeNavResolved.activeDefaultKey) as HomeView;
  }, [location.pathname, homeNavResolved.activeDefaultKey]);

  useTaskSocketHandlers();

  const handleViewChange = useCallback(
    (view: HomeView) => {
      navigate(`${HOME_BASE_PATH}/${view}`);
    },
    [navigate]
  );

  return (
    <>
      <div className="wl-frame">
        {/* Left sidebar */}
        <HomeLeftSidebar activeView={activeView} onViewChange={handleViewChange} />

        <div className="wl-frame-pane">
          <Outlet />
        </div>
      </div>

      {createPortal(<TaskDrawer />, document.body, 'home-task-drawer')}
      {createPortal(<ProjectSettingsModal onClose={() => {}} />, document.body, 'project-settings-modal')}
      {createPortal(<SurveyPromptModal />, document.body, 'survey-modal')}
    </>
  );
});

HomeLayout.displayName = 'HomeLayout';

export default HomeLayout;
