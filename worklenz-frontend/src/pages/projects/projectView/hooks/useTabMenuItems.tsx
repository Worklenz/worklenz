import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TabsProps } from '@/shared/antd-imports';
import TaskListV2 from '@/components/task-list-v2/TaskListV2';
import { SavedViewTabLabel } from '@/components/projects/saved-views/saved-view-tab-label';
import {
  toRoadmapViewTabKey,
  toSavedViewTabKey,
} from '@/features/projects/singleProject/saved-views/saved-view-config';
import { RoadmapTabContext } from '@/features/roadmap/roadmap-tab-context';
import { getFilteredTabItems } from '@/lib/project/project-view-constants';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type {
  IProjectSavedView,
  IRoadmapSavedView,
} from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import { canEditRoadmapTab, type RoadmapActor } from '@/utils/roadmap-layout-permissions';
import { ProjectTabLabel } from '../components/ProjectTabLabel';

export interface UseTabMenuItemsParams {
  projectId: string | undefined;
  translationsReady: boolean;
  currentSession: ILocalSession | null;
  selectedProject: IProjectViewModel | null;
  canCreateTask: boolean;
  isSoftwareProject: boolean;
  primaryTabKeys: string[];
  headerPinnedTabs: string[];
  activeTab: string;
  pinnedTab: string;
  pinToDefaultTab: (itemKey: string) => void;
  savedViews: IProjectSavedView[];
  handleSavedViewDeleted: (viewId: string) => void;
  roadmapViews?: IRoadmapSavedView[];
  roadmapActor?: RoadmapActor;
  handleRoadmapViewDeleted?: (viewId: string) => void;
}

const NO_ROADMAP_VIEWS: IRoadmapSavedView[] = [];

const noop = () => {};

export const useTabMenuItems = ({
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
  roadmapViews = NO_ROADMAP_VIEWS,
  roadmapActor,
  handleRoadmapViewDeleted = noop,
}: UseTabMenuItemsParams): NonNullable<TabsProps['items']> => {
  // Rebuild the items when the language changes.
  const { t } = useTranslation('project-view');

  // Memoized tab menu items with enhanced styling
  return useMemo(() => {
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

    const menuItems = visibleTabItems.map(item => ({
      key: item.key,
      disabled: false, // Never disable at Ant Design level - we handle clicks manually
      label: (
        <ProjectTabLabel
          label={item.label}
          disabled={item.disabled}
          disabledReason={item.disabledReason}
          showPin={
            !isSoftwareProject &&
            (item.key === 'tasks-list' || item.key === 'board') &&
            !item.disabled
          }
          isPinned={item.key === pinnedTab}
          onPin={() => pinToDefaultTab(item.key)}
        />
      ),
      children: item.element,
    }));

    // Like saved views, Roadmap tabs live in "More" and only get a tab while open or pinned to the
    // header. They sit right after the built-in Roadmap tab when that one is showing.
    const roadmapTab = filteredTabItems.find(item => item.key === 'roadmap');
    let withRoadmapViews = menuItems;
    if (!isSoftwareProject && projectId && roadmapTab && !roadmapTab.disabled && roadmapActor) {
      const roadmapViewItems = roadmapViews
        .filter(view => {
          const key = toRoadmapViewTabKey(view.id);
          return key === activeTab || headerPinnedTabs.includes(key);
        })
        .map(view => {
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
              <RoadmapTabContext.Provider value={view.id}>
                {roadmapTab.element}
              </RoadmapTabContext.Provider>
            ),
          };
        });
      const roadmapIndex = menuItems.findIndex(item => item.key === 'roadmap');
      const insertAt = roadmapIndex === -1 ? menuItems.length : roadmapIndex + 1;
      withRoadmapViews = [
        ...menuItems.slice(0, insertAt),
        ...roadmapViewItems,
        ...menuItems.slice(insertAt),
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
};
