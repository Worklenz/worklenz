import React from 'react';
import {
  act,
  createEvent,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import { MoreTabsTrigger } from '../components/MoreTabsTrigger';

const mocks = vi.hoisted(() => ({
  getFilteredTabItems: vi.fn(),
}));

vi.mock('@/lib/project/project-view-constants', () => ({
  getFilteredTabItems: mocks.getFilteredTabItems,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('../constants', () => ({
  PROJECT_SETTINGS_MENU_KEY: '__project_settings__',
}));

import { useMoreTabsMenu, type UseMoreTabsMenuParams } from './useMoreTabsMenu';

const makeSession = (): ILocalSession => ({
  id: 'user-1',
  name: 'User',
  email: 'u@example.com',
});

const makeProject = (overrides: Partial<IProjectViewModel> = {}): IProjectViewModel => ({
  id: 'proj-1',
  name: 'Alpha',
  is_guest: false,
  ...overrides,
});

const makeSavedView = (id: string, name: string): IProjectSavedView => ({
  id,
  project_id: 'proj-1',
  name,
  base_view: 'tasks-list',
  config: {
    version: 1,
    priorities: [],
    statuses: [],
    phases: [],
    members: [],
    labels: [],
    search: '',
    archived: false,
    group: 'status',
    sort_field: '',
    sort_order: 'ASC',
  },
  sort_order: 0,
  created_by: null,
  created_by_name: null,
  created_at: '',
  updated_at: '',
});

describe('useMoreTabsMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getFilteredTabItems.mockReturnValue([
      { key: 'tasks-list', label: 'Task List', disabled: false },
      { key: 'board', label: 'Board', disabled: false },
      { key: 'all-attachments', label: 'Files', disabled: false },
      { key: 'roadmap', label: 'Roadmap', disabled: true },
    ]);
  });

  const makeParams = (overrides: Partial<UseMoreTabsMenuParams> = {}): UseMoreTabsMenuParams => ({
    translationsReady: true,
    currentSession: makeSession(),
    selectedProject: makeProject(),
    canCreateTask: true,
    isSoftwareProject: false,
    primaryTabKeys: ['tasks-list', 'board'],
    headerPinnedTabs: [],
    toggleHeaderPinnedTab: vi.fn(),
    savedViews: [],
    activeTab: 'tasks-list',
    handleTabChange: vi.fn(),
    handleOpenProjectSettings: vi.fn(),
    ...overrides,
  });

  it('returns null when translations are not ready', () => {
    const { result } = renderHook(() => useMoreTabsMenu(makeParams({ translationsReady: false })));
    expect(result.current).toBeNull();
  });

  it('returns null for regular projects when no overflow tabs and no saved views exist', () => {
    const { result } = renderHook(() =>
      useMoreTabsMenu(
        makeParams({
          primaryTabKeys: ['tasks-list', 'board', 'all-attachments', 'roadmap'],
          savedViews: [],
        })
      )
    );
    expect(result.current).toBeNull();
  });

  it('builds overflow items and saved views group with HeaderPinButton and selection', () => {
    const toggleHeaderPinnedTab = vi.fn();
    const handleTabChange = vi.fn();
    const { result } = renderHook(() =>
      useMoreTabsMenu(
        makeParams({
          headerPinnedTabs: ['all-attachments'],
          savedViews: [makeSavedView('v-1', 'Urgent')],
          activeTab: 'view:v-1',
          toggleHeaderPinnedTab,
          handleTabChange,
        })
      )
    );

    const menu = result.current!;
    expect(menu).not.toBeNull();
    expect(menu.selectedKeys).toEqual(['view:v-1']);

    const items = menu.items!;
    expect(items).toHaveLength(4); // 2 overflow + divider + group
    expect(items[2]).toEqual({ type: 'divider' });

    const groupItem = items[3] as {
      type: string;
      key: string;
      label: string;
      children: Array<{ key: string; label: React.ReactNode }>;
    };
    expect(groupItem.type).toBe('group');
    expect(groupItem.key).toBe('__saved_views__');
    expect(groupItem.label).toBe('Saved views');

    const overflowFirst = items[0] as { key: string; label: React.ReactNode };
    const savedFirst = groupItem.children[0];
    render(
      <div>
        <div data-testid="overflow-row">{overflowFirst.label}</div>
        <div data-testid="saved-row">{savedFirst.label}</div>
      </div>
    );

    const pinButtons = screen.getAllByRole('button');
    expect(pinButtons[0]).toHaveAttribute('aria-pressed', 'true');
    expect(pinButtons[1]).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(pinButtons[0]);
    expect(toggleHeaderPinnedTab).toHaveBeenCalledWith('all-attachments', false);

    fireEvent.click(pinButtons[1]);
    expect(toggleHeaderPinnedTab).toHaveBeenCalledWith('view:v-1', true);

    menu.onClick?.({ key: 'all-attachments' } as never);
    expect(handleTabChange).toHaveBeenCalledWith('all-attachments');
  });

  it('uses Enter on the pin button without activating the containing tab menu item', async () => {
    const toggleHeaderPinnedTab = vi.fn();
    const handleTabChange = vi.fn();
    const handleMenuKeyDown = vi.fn();

    const MenuHarness = () => {
      const [headerPinnedTabs, setHeaderPinnedTabs] = React.useState<string[]>([]);
      const menu = useMoreTabsMenu(
        makeParams({
          headerPinnedTabs,
          toggleHeaderPinnedTab: (key, pinned) => {
            toggleHeaderPinnedTab(key, pinned);
            setHeaderPinnedTabs(previous =>
              pinned ? [...previous, key] : previous.filter(tabKey => tabKey !== key)
            );
          },
          handleTabChange,
        })
      );

      return (
        <MoreTabsTrigger
          menu={menu ? { ...menu, onKeyDown: handleMenuKeyDown } : null}
          isSoftwareProject={false}
        />
      );
    };

    render(<MenuHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    const filesMenuItem = await screen.findByRole('menuitem', { name: /Files/i });
    const pinButton = within(filesMenuItem).getByRole('button', { name: 'Show in header' });
    act(() => pinButton.focus());
    const enterKeyDown = createEvent.keyDown(pinButton, { key: 'Enter', code: 'Enter' });
    fireEvent(pinButton, enterKeyDown);

    expect(enterKeyDown.defaultPrevented).toBe(false);
    expect(handleMenuKeyDown).not.toHaveBeenCalled();
    expect(handleTabChange).not.toHaveBeenCalled();

    // JSDOM does not synthesize a native button click from Enter keydown.
    fireEvent.click(pinButton);
    expect(toggleHeaderPinnedTab).toHaveBeenCalledWith('all-attachments', true);
    expect(
      within(filesMenuItem).getByRole('button', { name: 'Remove from header' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(handleTabChange).not.toHaveBeenCalled();
  });

  it('includes Project settings for non-guest software projects and handles its click', () => {
    const handleOpenProjectSettings = vi.fn();
    const handleTabChange = vi.fn();
    const { result } = renderHook(() =>
      useMoreTabsMenu(
        makeParams({
          isSoftwareProject: true,
          primaryTabKeys: ['tasks-list', 'board', 'all-attachments', 'roadmap'],
          savedViews: [makeSavedView('v-1', 'Urgent')],
          handleOpenProjectSettings,
          handleTabChange,
        })
      )
    );

    const menu = result.current!;
    expect(menu).not.toBeNull();
    expect(menu.items?.map(item => item?.key)).toEqual(['__project_settings__']);

    menu.onClick?.({ key: '__project_settings__' } as never);
    expect(handleOpenProjectSettings).toHaveBeenCalledTimes(1);
    expect(handleTabChange).not.toHaveBeenCalled();
  });

  it('omits Project settings for guest users in software projects', () => {
    const { result } = renderHook(() =>
      useMoreTabsMenu(
        makeParams({
          isSoftwareProject: true,
          selectedProject: makeProject({ is_guest: true }),
          primaryTabKeys: ['tasks-list', 'board', 'all-attachments', 'roadmap'],
        })
      )
    );

    expect(result.current?.items).toEqual([]);
  });
});
