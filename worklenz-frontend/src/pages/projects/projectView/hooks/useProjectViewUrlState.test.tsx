import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import {
  useProjectViewUrlState,
  type UseProjectViewUrlStateOptions,
} from './useProjectViewUrlState';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  navigate: vi.fn(),
  toggleUpgradeModal: vi.fn((source: string) => ({
    type: 'adminCenter/toggleUpgradeModal',
    payload: source,
  })),
  getFilteredTabItems: vi.fn(),
  isSoftwareProjectType: vi.fn((type?: string) => type === 'software'),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/features/admin-center/admin-center.slice', () => ({
  toggleUpgradeModal: mocks.toggleUpgradeModal,
}));

vi.mock('@/lib/project/project-view-constants', () => ({
  getFilteredTabItems: mocks.getFilteredTabItems,
}));

vi.mock('@/lib/project/software-project', () => ({
  isSoftwareProjectType: mocks.isSoftwareProjectType,
}));

vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

const baseSession = { id: 'user-1' } as ILocalSession;
const baseProject = { id: 'proj-1', project_type: 'general' } as IProjectViewModel;

const createWrapper = (initialEntries: string[]) => {
  const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
  );
  return Wrapper;
};

describe('useProjectViewUrlState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getFilteredTabItems.mockReturnValue([
      { key: 'tasks-list', label: 'Task List', disabled: false },
      { key: 'board', label: 'Board', disabled: false },
      { key: 'roadmap', label: 'Roadmap', disabled: true },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('initializes activeTab, pinnedTab, and taskId from URL params and defaults tab when absent', () => {
    const { result: defaultResult } = renderHook(
      () =>
        useProjectViewUrlState({
          currentSession: baseSession,
          selectedProject: baseProject,
          canCreateTask: true,
          savedViews: [],
          savedViewsLoaded: false,
        }),
      { wrapper: createWrapper(['/worklenz/projects/proj-1']) }
    );

    expect(defaultResult.current.activeTab).toBe('tasks-list');
    expect(defaultResult.current.pinnedTab).toBe('');
    expect(defaultResult.current.taskId).toBe('');

    const { result: populatedResult } = renderHook(
      () =>
        useProjectViewUrlState({
          currentSession: baseSession,
          selectedProject: baseProject,
          canCreateTask: true,
          savedViews: [],
          savedViewsLoaded: false,
        }),
      {
        wrapper: createWrapper([
          '/worklenz/projects/proj-1?tab=board&pinned_tab=board&task=task-42',
        ]),
      }
    );

    expect(populatedResult.current.activeTab).toBe('board');
    expect(populatedResult.current.pinnedTab).toBe('board');
    expect(populatedResult.current.taskId).toBe('task-42');
  });

  it('only initializes pinnedTab from URL once until resetPinnedTabInitialized is called', () => {
    const props: UseProjectViewUrlStateOptions = {
      currentSession: baseSession,
      selectedProject: baseProject,
      canCreateTask: true,
      savedViews: [],
      savedViewsLoaded: false,
    };

    const { result, rerender } = renderHook(
      (hookProps: UseProjectViewUrlStateOptions) => useProjectViewUrlState(hookProps),
      {
        initialProps: props,
        wrapper: createWrapper(['/worklenz/projects/proj-1?tab=tasks-list&pinned_tab=tasks-list']),
      }
    );

    expect(result.current.pinnedTab).toBe('tasks-list');

    act(() => {
      result.current.setPinnedTab('board');
    });
    expect(result.current.pinnedTab).toBe('board');

    // Trigger URL effect re-run via savedViewsLoaded update; pinnedTab must NOT be overwritten
    rerender({ ...props, savedViewsLoaded: true });
    expect(result.current.pinnedTab).toBe('board');

    // After resetting the ref, URL pinned_tab is re-applied
    act(() => {
      result.current.resetPinnedTabInitialized();
    });
    rerender({ ...props, savedViewsLoaded: false });
    expect(result.current.pinnedTab).toBe('tasks-list');
  });

  it('falls back to first available tab and replaces URL when requested tab is unavailable for loaded project', () => {
    renderHook(
      () => {
        const location = useLocation();
        const state = useProjectViewUrlState({
          currentSession: baseSession,
          selectedProject: baseProject,
          canCreateTask: false,
          savedViews: [],
          savedViewsLoaded: false,
        });
        return { state, location };
      },
      { wrapper: createWrapper(['/worklenz/projects/proj-1?tab=nonexistent']) }
    );

    expect(mocks.navigate).toHaveBeenCalledWith(
      {
        pathname: '/worklenz/projects/proj-1',
        search: 'tab=tasks-list',
      },
      { replace: true }
    );
  });

  it('redirects disabled tab to first available tab and opens upgrade modal after 100ms', () => {
    vi.useFakeTimers();

    const { result } = renderHook(
      () =>
        useProjectViewUrlState({
          currentSession: baseSession,
          selectedProject: baseProject,
          canCreateTask: true,
          savedViews: [],
          savedViewsLoaded: false,
        }),
      { wrapper: createWrapper(['/worklenz/projects/proj-1?tab=roadmap']) }
    );

    expect(result.current.activeTab).toBe('tasks-list');
    expect(mocks.toggleUpgradeModal).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(mocks.toggleUpgradeModal).toHaveBeenCalledWith('project_view');
    expect(mocks.dispatch).toHaveBeenCalled();
  });

  it('keeps saved view tab while loading or present, and falls back to tasks-list when deleted', () => {
    const savedViews = [{ id: 'sv-1', name: 'My View' } as IProjectSavedView];

    const { result, rerender } = renderHook(
      (hookProps: UseProjectViewUrlStateOptions) => useProjectViewUrlState(hookProps),
      {
        initialProps: {
          currentSession: baseSession,
          selectedProject: baseProject,
          canCreateTask: true,
          savedViews: [] as IProjectSavedView[],
          savedViewsLoaded: false,
        },
        wrapper: createWrapper(['/worklenz/projects/proj-1?tab=view%3Asv-1']),
      }
    );

    expect(result.current.activeTab).toBe('view:sv-1');
    expect(mocks.navigate).not.toHaveBeenCalled();

    // When loaded and view exists, keep view:sv-1
    rerender({
      currentSession: baseSession,
      selectedProject: baseProject,
      canCreateTask: true,
      savedViews,
      savedViewsLoaded: true,
    });
    expect(result.current.activeTab).toBe('view:sv-1');
    expect(mocks.navigate).not.toHaveBeenCalled();

    // When loaded and view is missing, fall back to tasks-list and update URL
    rerender({
      currentSession: baseSession,
      selectedProject: baseProject,
      canCreateTask: true,
      savedViews: [],
      savedViewsLoaded: true,
    });
    expect(result.current.activeTab).toBe('tasks-list');
    expect(mocks.navigate).toHaveBeenCalledWith(
      {
        pathname: '/worklenz/projects/proj-1',
        search: 'tab=tasks-list',
      },
      { replace: true }
    );
  });
});
