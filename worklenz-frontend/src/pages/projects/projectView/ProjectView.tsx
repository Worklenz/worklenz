import React, { useCallback, useMemo } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Tabs } from '@/shared/antd-imports';
import {
  isTaskListProfilingEnabled,
  recordTaskListRender,
} from '@/components/task-list-v2/task-list-profiling';
import { CreateIssueModal } from '@/components/projects/create-issue/create-issue-modal';
import { ProjectSetupBanner } from '@/components/projects/project-setup-banner/project-setup-banner';
import { SprintHealthBar } from '@/components/projects/sprint-health-bar/sprint-health-bar';
import { toRoadmapViewTabKey } from '@/features/projects/singleProject/saved-views/saved-view-config';
import {
  selectRoadmapViews,
  selectSavedViews,
} from '@/features/projects/singleProject/saved-views/saved-views.slice';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import useTaskCreationPermission from '@/hooks/useTaskCreationPermission';
import { useTimerInitialization } from '@/hooks/useTimerInitialization';
import { DEFAULT_PRIMARY_TABS, SOFTWARE_PRIMARY_TABS } from '@/lib/project/project-view-constants';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import { decodeHtmlEntities } from '@/utils/html-entities';
import type { RoadmapActor } from '@/utils/roadmap-layout-permissions';
import { MoreTabsTrigger } from './components/MoreTabsTrigger';
import ProjectViewHeader from './components/ProjectViewHeader';
import { ProjectViewPortals } from './components/ProjectViewPortals';
import ProjectViewSkeleton from './components/ProjectViewSkeleton';
import { useHeaderPinnedTabs } from './hooks/useHeaderPinnedTabs';
import { useMoreTabsMenu } from './hooks/useMoreTabsMenu';
import { usePinDefaultTab } from './hooks/usePinDefaultTab';
import { useProjectInitialization } from './hooks/useProjectInitialization';
import { useProjectSettingsModal } from './hooks/useProjectSettingsModal';
import { useProjectSocketEvents } from './hooks/useProjectSocketEvents';
import { useProjectTabChange } from './hooks/useProjectTabChange';
import { useProjectViewUrlState } from './hooks/useProjectViewUrlState';
import { useSavedViewSync } from './hooks/useSavedViewSync';
import { useTabLabels } from './hooks/useTabLabels';
import { useTabMenuItems } from './hooks/useTabMenuItems';
import { useTaskDrawerDeepLink } from './hooks/useTaskDrawerDeepLink';
import './project-view.css';

const ProjectView = React.memo(() => {
  const [searchParams] = useSearchParams();
  const { projectId } = useParams();
  const { t } = useTranslation('project-view');

  // Memoized selectors to prevent unnecessary re-renders
  const selectedProject = useAppSelector(state => state.projectReducer.project);
  const projectLoading = useAppSelector(state => state.projectReducer.projectLoading);
  const showTaskDrawer = useAppSelector(state => state.taskDrawerReducer.showTaskDrawer);
  const savedViews = useAppSelector(selectSavedViews);
  const roadmapViews = useAppSelector(selectRoadmapViews);
  const savedViewsLoaded = useAppSelector(state => state.savedViewsReducer.loaded);
  const activeSavedViewId = useAppSelector(state => state.savedViewsReducer.activeViewId);

  // Optimize document title updates
  useDocumentTitle(decodeHtmlEntities(selectedProject?.name) || t('projectView'));

  // Get auth service and current session
  const authService = useAuthService();
  const currentSession = useMemo(() => authService.getCurrentSession(), [authService]);
  const { canCreateTask } = useTaskCreationPermission();

  // Initialize timer state from backend when project view loads
  useTimerInitialization();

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

  useProjectSocketEvents({
    currentSession,
    projectId,
    currentUserId: currentSession?.id,
  });

  const { activeTab, setActiveTab, pinnedTab, setPinnedTab, taskId, resetPinnedTabInitialized } =
    useProjectViewUrlState({
      currentSession,
      selectedProject,
      canCreateTask,
      savedViews,
      savedViewsLoaded,
      roadmapViews,
    });

  const translationsReady = useTabLabels();

  const isInitialized = useProjectInitialization({
    projectId,
    currentSession,
    authService,
    resetPinnedTabInitialized,
  });

  useTaskDrawerDeepLink({ taskId, isInitialized });

  const pinToDefaultTab = usePinDefaultTab({
    projectId,
    activeTab,
    taskId,
    setPinnedTab,
  });

  const handleTabChange = useProjectTabChange({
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
    roadmapViews,
  });

  const handleSavedViewDeleted = useSavedViewSync({
    projectId,
    activeTab,
    isInitialized,
    savedViews,
    activeSavedViewId,
    handleTabChange,
  });

  // Deleting the open Roadmap tab falls back to the built-in Roadmap tab.
  const handleRoadmapViewDeleted = useCallback(
    (viewId: string) => {
      if (activeTab === toRoadmapViewTabKey(viewId)) handleTabChange('roadmap');
    },
    [activeTab, handleTabChange]
  );

  const isSoftwareProject = isSoftwareProjectType(selectedProject?.project_type);
  const primaryTabKeys = isSoftwareProject ? SOFTWARE_PRIMARY_TABS : DEFAULT_PRIMARY_TABS;

  const { headerPinnedTabs, toggleHeaderPinnedTab } = useHeaderPinnedTabs(projectId);

  const handleOpenProjectSettings = useProjectSettingsModal({
    projectId,
    selectedProject,
  });

  const tabMenuItems = useTabMenuItems({
    projectId,
    translationsReady,
    currentSession,
    selectedProject,
    canCreateTask,
    isSoftwareProject,
    primaryTabKeys,
    headerPinnedTabs,
    activeTab,
    pinnedTab,
    pinToDefaultTab,
    savedViews,
    handleSavedViewDeleted,
    roadmapViews,
    roadmapActor,
    handleRoadmapViewDeleted,
  });

  const moreTabsMenu = useMoreTabsMenu({
    translationsReady,
    currentSession,
    selectedProject,
    canCreateTask,
    isSoftwareProject,
    primaryTabKeys,
    headerPinnedTabs,
    toggleHeaderPinnedTab,
    savedViews,
    activeTab,
    handleTabChange,
    handleOpenProjectSettings,
    roadmapViews,
  });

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
      {isNewProject && projectId && <ProjectSetupBanner projectId={projectId} />}

      {projectId && isSoftwareProject && (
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
                right: (
                  <MoreTabsTrigger menu={moreTabsMenu} isSoftwareProject={isSoftwareProject} />
                ),
              }
            : undefined
        }
        destroyOnHidden={true}
        animated={{
          inkBar: true,
          tabPane: false,
        }}
        size="small"
      />

      {isTaskListProfilingEnabled ? (
        <React.Profiler id="project-portals" onRender={recordTaskListRender}>
          <ProjectViewPortals />
        </React.Profiler>
      ) : (
        <ProjectViewPortals />
      )}
    </div>
  );
});

ProjectView.displayName = 'ProjectView';

const ProfiledProjectView = () => (
  <React.Profiler id="project-view" onRender={recordTaskListRender}>
    <ProjectView />
  </React.Profiler>
);

export default isTaskListProfilingEnabled ? ProfiledProjectView : ProjectView;
