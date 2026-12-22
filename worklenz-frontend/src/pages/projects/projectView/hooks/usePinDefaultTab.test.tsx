import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  updateDefaultTab: vi.fn(),
  invalidateTags: vi.fn((tags: unknown) => ({ type: 'projectsApi/invalidateTags', payload: tags })),
  setProjectMemberDefaultView: vi.fn((payload: unknown) => ({
    type: 'projects/setProjectMemberDefaultView',
    payload,
  })),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/api/projects/projects.api.service', () => ({
  projectsApiService: {
    updateDefaultTab: mocks.updateDefaultTab,
  },
}));

vi.mock('@/api/projects/projects.v1.api.service', () => ({
  projectsApi: {
    util: {
      invalidateTags: mocks.invalidateTags,
    },
  },
}));

vi.mock('@/features/projects/projectsSlice', () => ({
  setProjectMemberDefaultView: mocks.setProjectMemberDefaultView,
}));

vi.mock('@/lib/project/project-view-constants', () => ({
  tabItems: [
    { key: 'backlog', isPinned: true },
    { key: 'tasks-list', isPinned: true },
    { key: 'board', isPinned: false },
  ],
}));

import { tabItems } from '@/lib/project/project-view-constants';
import { usePinDefaultTab } from './usePinDefaultTab';

const LocationProbe = ({ onLocation }: { onLocation: (search: string) => void }) => {
  const location = useLocation();
  React.useEffect(() => {
    onLocation(location.search);
  }, [location.search, onLocation]);
  return null;
};

describe('usePinDefaultTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tabItems.forEach(item => {
      item.isPinned = item.key === 'tasks-list';
    });
  });

  const renderWithRouter = (
    initialUrl: string,
    props: {
      projectId: string | undefined;
      activeTab: string;
      taskId: string;
      setPinnedTab: (tabKey: string) => void;
    }
  ) => {
    let latestSearch = '';
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <MemoryRouter initialEntries={[initialUrl]}>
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
    const hook = renderHook(() => usePinDefaultTab(props), { wrapper });
    return { ...hook, getSearch: () => latestSearch };
  };

  it('no-ops when projectId or itemKey is missing', async () => {
    const setPinnedTab = vi.fn();
    const { result } = renderWithRouter('/worklenz/projects/proj-1', {
      projectId: undefined,
      activeTab: 'tasks-list',
      taskId: '',
      setPinnedTab,
    });

    await act(async () => {
      await result.current('board');
    });
    expect(mocks.updateDefaultTab).not.toHaveBeenCalled();

    const withProject = renderWithRouter('/worklenz/projects/proj-1', {
      projectId: 'proj-1',
      activeTab: 'tasks-list',
      taskId: '',
      setPinnedTab,
    });
    await act(async () => {
      await withProject.result.current('');
    });
    expect(mocks.updateDefaultTab).not.toHaveBeenCalled();
  });

  it('pins board as default view, updates URL with taskId, updates tabItems, and dispatches', async () => {
    const setPinnedTab = vi.fn();
    mocks.updateDefaultTab.mockResolvedValueOnce({ done: true });

    const { result, getSearch } = renderWithRouter('/worklenz/projects/proj-1?tab=tasks-list', {
      projectId: 'proj-1',
      activeTab: 'tasks-list',
      taskId: 'task-42',
      setPinnedTab,
    });

    await act(async () => {
      await result.current('board');
    });

    expect(mocks.updateDefaultTab).toHaveBeenCalledWith({
      project_id: 'proj-1',
      default_view: 'BOARD',
    });
    expect(setPinnedTab).toHaveBeenCalledWith('board');

    const params = new URLSearchParams(getSearch());
    expect(params.get('tab')).toBe('tasks-list');
    expect(params.get('pinned_tab')).toBe('board');
    expect(params.get('task')).toBe('task-42');

    expect(tabItems.find(i => i.key === 'board')?.isPinned).toBe(true);
    expect(tabItems.find(i => i.key === 'tasks-list')?.isPinned).toBe(false);
    expect(mocks.setProjectMemberDefaultView).toHaveBeenCalledWith({
      projectId: 'proj-1',
      defaultView: 'BOARD',
    });
    expect(mocks.invalidateTags).toHaveBeenCalledWith([{ type: 'Projects', id: 'LIST' }]);
    expect(mocks.dispatch).toHaveBeenCalledTimes(2);
  });

  it('pins tasks-list as TASK_LIST and omits task param when taskId is empty', async () => {
    const setPinnedTab = vi.fn();
    mocks.updateDefaultTab.mockResolvedValueOnce({ done: true });

    const { result, getSearch } = renderWithRouter('/worklenz/projects/proj-1?tab=board', {
      projectId: 'proj-1',
      activeTab: 'board',
      taskId: '',
      setPinnedTab,
    });

    await act(async () => {
      await result.current('tasks-list');
    });

    expect(mocks.updateDefaultTab).toHaveBeenCalledWith({
      project_id: 'proj-1',
      default_view: 'TASK_LIST',
    });
    const params = new URLSearchParams(getSearch());
    expect(params.get('tab')).toBe('board');
    expect(params.get('pinned_tab')).toBe('tasks-list');
    expect(params.has('task')).toBe(false);
  });

  it('does not update state when response done is false and handles errors gracefully', async () => {
    const setPinnedTab = vi.fn();
    mocks.updateDefaultTab.mockResolvedValueOnce({ done: false });

    const { result } = renderWithRouter('/worklenz/projects/proj-1', {
      projectId: 'proj-1',
      activeTab: 'tasks-list',
      taskId: '',
      setPinnedTab,
    });

    await act(async () => {
      await result.current('board');
    });
    expect(setPinnedTab).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.updateDefaultTab.mockRejectedValueOnce(new Error('Network error'));

    await act(async () => {
      await result.current('board');
    });
    expect(consoleSpy).toHaveBeenCalledWith('Error updating default tab:', expect.any(Error));
    consoleSpy.mockRestore();
  });
});
