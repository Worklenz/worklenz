import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CrownOutlined } from '@ant-design/icons';
import { Flex, SettingOutlined } from '@/shared/antd-imports';
import type { MenuProps } from '@/shared/antd-imports';
import {
  toRoadmapViewTabKey,
  toSavedViewTabKey,
} from '@/features/projects/singleProject/saved-views/saved-view-config';
import { getFilteredTabItems } from '@/lib/project/project-view-constants';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type {
  IProjectSavedView,
  IRoadmapSavedView,
} from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import { HeaderPinCheckbox } from '../components/HeaderPinCheckbox';
import { PROJECT_SETTINGS_MENU_KEY } from '../constants';

export interface UseMoreTabsMenuParams {
  translationsReady: boolean;
  currentSession: ILocalSession | null;
  selectedProject: IProjectViewModel | null;
  canCreateTask: boolean;
  isSoftwareProject: boolean;
  primaryTabKeys: string[];
  headerPinnedTabs: string[];
  toggleHeaderPinnedTab: (key: string, pinned: boolean) => void;
  savedViews: IProjectSavedView[];
  activeTab: string;
  handleTabChange: (key: string) => void;
  handleOpenProjectSettings: () => void;
  roadmapViews?: IRoadmapSavedView[];
}

const NO_ROADMAP_VIEWS: IRoadmapSavedView[] = [];

export const useMoreTabsMenu = ({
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
  roadmapViews = NO_ROADMAP_VIEWS,
}: UseMoreTabsMenuParams): MenuProps | null => {
  const { t } = useTranslation('project-view');

  return useMemo<MenuProps | null>(() => {
    if (!translationsReady) return null;

    const listTab = getFilteredTabItems(currentSession, selectedProject, canCreateTask).find(
      item => item.key === 'tasks-list'
    );
    const savedViewTabs =
      !isSoftwareProject && listTab && !listTab.disabled
        ? savedViews.map(view => ({ key: toSavedViewTabKey(view.id), name: view.name }))
        : [];

    const roadmapTab = getFilteredTabItems(currentSession, selectedProject, canCreateTask).find(
      item => item.key === 'roadmap'
    );
    const roadmapViewTabs =
      !isSoftwareProject && roadmapTab && !roadmapTab.disabled
        ? roadmapViews.map(view => ({ key: toRoadmapViewTabKey(view.id), name: view.name }))
        : [];

    const overflowTabs = getFilteredTabItems(currentSession, selectedProject, canCreateTask).filter(
      item => !primaryTabKeys.includes(item.key)
    );
    // Regular projects already expose settings in the header, so no "More" dropdown
    // is needed when nothing overflows.
    if (
      !isSoftwareProject &&
      overflowTabs.length === 0 &&
      savedViewTabs.length === 0 &&
      roadmapViewTabs.length === 0
    ) {
      return null;
    }
    const isGuest = selectedProject?.is_guest === true;
    const items: MenuProps['items'] = overflowTabs.map(item => {
      const isPinnedToHeader = headerPinnedTabs.includes(item.key);
      return {
        key: item.key,
        label: (
          <Flex align="center" gap={8}>
            <HeaderPinCheckbox
              isPinned={isPinnedToHeader}
              onChange={pinned => toggleHeaderPinnedTab(item.key, pinned)}
            />
            {item.label}
            {item.disabled && <CrownOutlined style={{ fontSize: 12, color: '#faad14' }} />}
          </Flex>
        ),
      };
    });
    const pushViewGroup = (
      groupKey: string,
      groupLabel: string,
      viewTabs: { key: string; name: string }[]
    ) => {
      if (!viewTabs.length) return;
      if (items.length) items.push({ type: 'divider' });
      items.push({
        type: 'group',
        key: groupKey,
        label: groupLabel,
        children: viewTabs.map(({ key, name }) => {
          const isPinnedToHeader = headerPinnedTabs.includes(key);
          return {
            key,
            label: (
              <Flex align="center" gap={8}>
                <HeaderPinCheckbox
                  isPinned={isPinnedToHeader}
                  onChange={pinned => toggleHeaderPinnedTab(key, pinned)}
                />
                {name}
              </Flex>
            ),
          };
        }),
      });
    };
    pushViewGroup(
      '__roadmap_views__',
      t('roadmapTabs', { defaultValue: 'Roadmap tabs' }),
      roadmapViewTabs
    );
    pushViewGroup(
      '__saved_views__',
      t('savedViews', { defaultValue: 'Saved views' }),
      savedViewTabs
    );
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
        savedViewTabs.some(view => view.key === activeTab) ||
        roadmapViewTabs.some(view => view.key === activeTab)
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
    roadmapViews,
    savedViews,
    selectedProject,
    t,
    toggleHeaderPinnedTab,
    translationsReady,
  ]);
};
