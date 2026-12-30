import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TabsProps } from '@/shared/antd-imports';
import TaskListV2 from '@/components/task-list-v2/TaskListV2';
import { SavedViewTabLabel } from '@/components/projects/saved-views/saved-view-tab-label';
import { toSavedViewTabKey } from '@/features/projects/singleProject/saved-views/saved-view-config';
import { getFilteredTabItems } from '@/lib/project/project-view-constants';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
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
}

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

    const listTab = filteredTabItems.find(item => item.key === 'tasks-list');
    if (isSoftwareProject || !projectId || !listTab || listTab.disabled) {
      return menuItems;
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

    return [...menuItems, ...savedViewItems];
  }, [
    savedViews,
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
