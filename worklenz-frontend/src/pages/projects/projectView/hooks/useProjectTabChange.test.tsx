import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  trackMixpanelEvent: vi.fn(),
  releaseDocsEditors: vi.fn(),
  getFilteredTabItems: vi.fn(),
  toggleUpgradeModal: vi.fn((source: string) => ({
    type: 'adminCenter/toggleUpgradeModal',
    payload: source,
  })),
  setProjectView: vi.fn((view: string) => ({ type: 'project/setProjectView', payload: view })),
  setShowTaskDrawer: vi.fn((show: boolean) => ({
    type: 'taskDrawer/setShowTaskDrawer',
    payload: show,
  })),
  exitSavedView: vi.fn((payload: unknown) => ({ type: 'savedViews/exit', payload })),
  fetchTasksV3: vi.fn((projectId: string) => ({
    type: 'taskManagement/fetchTasksV3',
    payload: projectId,
  })),
  hasBusinessFeatureAccess: vi.fn(() => true),
  hasFinanceViewPermission: vi.fn(() => true),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: mocks.trackMixpanelEvent }),
}));

vi.mock('@/pages/projects/project-view-1/docs/docs-editor-release', () => ({
  releaseDocsEditors: mocks.releaseDocsEditors,
}));

vi.mock('@/lib/project/project-view-constants', () => ({
  getFilteredTabItems: mocks.getFilteredTabItems,
}));

vi.mock('@/features/admin-center/admin-center.slice', () => ({
  toggleUpgradeModal: mocks.toggleUpgradeModal,
}));

vi.mock('@/features/project/project.slice', () => ({
  setProjectView: mocks.setProjectView,
}));

vi.mock('@/features/task-drawer/task-drawer.slice', () => ({
  setShowTaskDrawer: mocks.setShowTaskDrawer,
}));

vi.mock('@/features/projects/singleProject/saved-views/saved-views.slice', () => ({
  exitSavedView: mocks.exitSavedView,
}));

vi.mock('@/features/task-management/task-management.slice', () => ({
  fetchTasksV3: mocks.fetchTasksV3,
}));

vi.mock('@/utils/subscription-utils', () => ({
  hasBusinessFeatureAccess: mocks.hasBusinessFeatureAccess,
}));

vi.mock('@/utils/finance-permissions', () => ({
  hasFinanceViewPermission: mocks.hasFinanceViewPermission,
}));

import { useProjectTabChange, type UseProjectTabChangeParams } from './useProjectTabChange';

const LocationProbe = ({ onLocation }: { onLocation: (search: string) => void }) => {
  const location = useLocation();
  React.useEffect(() => {
    onLocation(location.search);
  }, [location.search, onLocation]);
  return null;
};

const makeSession = (): ILocalSession => ({
  id: 'user-1',
  name: 'User',
  email: 'u@example.com',
  owner: true,
  is_admin: true,
  subscription_type: 'ANNUAL_BUSINESS',
});

const makeProject = (): IProjectViewModel => ({
  id: 'proj-1',
  name: 'Project Alpha',
});

const makeSavedView = (id: string): IProjectSavedView => ({
  id,
  project_id: 'proj-1',
  name: 'My View',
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

describe('useProjectTabChange', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getFilteredTabItems.mockReturnValue([
      { key: 'tasks-list', label: 'Task List', disabled: false },
      { key: 'board', label: 'Board', disabled: false },
      { key: 'docs', label: 'Docs', disabled: false },
      { key: 'finance', label: 'Finance', disabled: false },
      { key: 'roadmap', label: 'Roadmap', disabled: true },
    ]);
  });

  const setup = (overrides: Partial<UseProjectTabChangeParams> = {}) => {
    let latestSearch = '';
    const setActiveTab = vi.fn();
    const props: UseProjectTabChangeParams = {
      projectId: 'proj-1',
      activeTab: 'tasks-list',
      pinnedTab: 'tasks-list',
      setActiveTab,
      currentSession: makeSession(),
      selectedProject: makeProject(),
      canCreateTask: true,
      showTaskDrawer: false,
      savedViews: [makeSavedView('view-1')],
      activeSavedViewId: null,
      ...overrides,
    };

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <MemoryRouter initialEntries={['/worklenz/projects/proj-1?tab=tasks-list']}>
        <LocationProbe
          onLocation={search => {
            latestSearch = search;
          }}
        />
        <Routes>
          <Route path="/worklenz/projects/:projectId" element={<>{children}</>} />
        </Routes>
      </MemoryRouter>
    );

    const hook = renderHook(() => useProjectTabChange(props), { wrapper });
    return { ...hook, setActiveTab, getSearch: () => latestSearch };
  };

  it('ignores unknown tabs and missing saved views', () => {
    const { result, setActiveTab } = setup();

    act(() => {
      result.current('unknown-tab');
      result.current('view:missing');
    });

    expect(setActiveTab).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('opens upgrade modal without switching when target tab is disabled', () => {
    const { result, setActiveTab } = setup();

    act(() => {
      result.current('roadmap');
    });

    expect(mocks.toggleUpgradeModal).toHaveBeenCalledWith('project_view');
    expect(setActiveTab).not.toHaveBeenCalled();
  });

  it('releases docs editors when leaving docs tab', () => {
    const { result } = setup({ activeTab: 'docs' });

    act(() => {
      result.current('docs');
    });
    expect(mocks.releaseDocsEditors).not.toHaveBeenCalled();

    act(() => {
      result.current('board');
    });
    expect(mocks.releaseDocsEditors).toHaveBeenCalledTimes(1);
  });

  it('tracks Mixpanel event when navigating to finance tab', () => {
    const { result } = setup();

    act(() => {
      result.current('finance');
    });

    expect(mocks.trackMixpanelEvent).toHaveBeenCalledWith('finance_tab_clicked', {
      source: 'project_view_header',
      project_id: 'proj-1',
      project_name: 'Project Alpha',
      user_type: 'annual_business',
      has_business_access: true,
      has_finance_permission: true,
      is_admin: true,
      tab_disabled: false,
    });
  });

  it('closes task drawer, updates projectView, fetches tasks-list, and updates URL', () => {
    const { result, setActiveTab, getSearch } = setup({
      activeTab: 'board',
      pinnedTab: 'board',
      showTaskDrawer: true,
    });

    act(() => {
      result.current('tasks-list');
    });

    expect(mocks.setShowTaskDrawer).toHaveBeenCalledWith(false);
    expect(mocks.fetchTasksV3).toHaveBeenCalledWith('proj-1');
    expect(setActiveTab).toHaveBeenCalledWith('tasks-list');
    expect(mocks.setProjectView).toHaveBeenCalledWith('list');

    const params = new URLSearchParams(getSearch());
    expect(params.get('tab')).toBe('tasks-list');
    expect(params.get('pinned_tab')).toBe('board');
  });

  it('exits saved view when switching from saved view to regular tab, and sets kanban for board', () => {
    const { result } = setup({
      activeTab: 'view:view-1',
      activeSavedViewId: 'view-1',
    });

    act(() => {
      result.current('board');
    });

    expect(mocks.exitSavedView).toHaveBeenCalledWith({ projectId: 'proj-1', refetch: false });
    expect(mocks.setProjectView).toHaveBeenCalledWith('kanban');
    expect(mocks.fetchTasksV3).not.toHaveBeenCalled();
  });

  it('navigates to valid saved view tab without exiting saved view', () => {
    const { result, setActiveTab, getSearch } = setup({
      activeTab: 'tasks-list',
      activeSavedViewId: 'view-1',
    });

    act(() => {
      result.current('view:view-1');
    });

    expect(mocks.exitSavedView).not.toHaveBeenCalled();
    expect(setActiveTab).toHaveBeenCalledWith('view:view-1');
    expect(new URLSearchParams(getSearch()).get('tab')).toBe('view:view-1');
  });
});
