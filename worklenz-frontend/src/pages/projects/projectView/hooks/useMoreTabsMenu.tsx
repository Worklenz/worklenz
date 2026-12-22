import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CrownOutlined } from '@ant-design/icons';
import { Flex, SettingOutlined } from '@/shared/antd-imports';
import type { MenuProps } from '@/shared/antd-imports';
import { toSavedViewTabKey } from '@/features/projects/singleProject/saved-views/saved-view-config';
import { getFilteredTabItems } from '@/lib/project/project-view-constants';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';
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
}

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
};
