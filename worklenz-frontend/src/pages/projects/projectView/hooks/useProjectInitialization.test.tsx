import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import {
  useProjectInitialization,
  type UseProjectInitializationOptions,
} from './useProjectInitialization';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  navigate: vi.fn(),
  messageError: vi.fn(),
  loadProjectMetadata: vi.fn(),
  startInitialTaskListLoad: vi.fn(),
  classifyProjectLoadResult: vi.fn(),
  resolveProjectGroupBy: vi.fn(() => ({ taskListGroupBy: 'status', boardGroupBy: 'status' })),
  storeStatuses: [{ id: 'st-1' }] as Array<{ id: string }>,
  verifyAuthResult: Promise.resolve({
    authenticated: false,
    user: null as unknown as ILocalSession,
  }),
  setCurrentSession: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/app/store', () => ({
  store: {
    getState: () => ({
      taskStatusReducer: { status: mocks.storeStatuses },
    }),
  },
}));

vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/antd-imports')>();
  return {
    ...actual,
    message: {
      ...actual.message,
      error: mocks.messageError,
    },
  };
});

vi.mock('../utils/project-metadata-loader', () => ({
  loadProjectMetadata: mocks.loadProjectMetadata,
  startInitialTaskListLoad: mocks.startInitialTaskListLoad,
}));

vi.mock('../utils/projectLoadResult', () => ({
  classifyProjectLoadResult: mocks.classifyProjectLoadResult,
  resolveProjectGroupBy: mocks.resolveProjectGroupBy,
}));

vi.mock('@/features/auth/authSlice', () => ({
  verifyAuthentication: vi.fn(() => ({ type: 'auth/verifyAuthentication' })),
}));

vi.mock('@/features/user/userSlice', () => ({
  setUser: vi.fn(user => ({ type: 'user/setUser', payload: user })),
}));

vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

const createWrapper = (initialEntries: string[]) => {
  const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
  );
  return Wrapper;
};

const baseSession = { id: 'user-1', team_id: 'team-1' } as ILocalSession;

describe('useProjectInitialization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeStatuses = [{ id: 'st-1' }];
    mocks.verifyAuthResult = Promise.resolve({
      authenticated: false,
      user: null as unknown as ILocalSession,
    });
    mocks.dispatch.mockImplementation((action: { type?: string }) => {
      if (action?.type === 'auth/verifyAuthentication') {
        return { unwrap: () => mocks.verifyAuthResult };
      }
      return action;
    });
    mocks.loadProjectMetadata.mockResolvedValue([{ status: 'fulfilled', value: { payload: {} } }]);
    mocks.startInitialTaskListLoad.mockResolvedValue(undefined);
    mocks.classifyProjectLoadResult.mockReturnValue({
      kind: 'ok',
      project: {
        id: 'proj-1',
        task_list_group_by: 'priority',
        board_group_by: 'phase',
      } as IProjectViewModel,
    });
    mocks.resolveProjectGroupBy.mockReturnValue({
      taskListGroupBy: 'priority',
      boardGroupBy: 'phase',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads metadata, initializes grouping, restores filters, and marks initialized', async () => {
    const resetPinnedTabInitialized = vi.fn();

    const { result } = renderHook(
      () =>
        useProjectInitialization({
          projectId: 'proj-1',
          currentSession: baseSession,
          authService: { setCurrentSession: mocks.setCurrentSession },
          resetPinnedTabInitialized,
        }),
      { wrapper: createWrapper(['/worklenz/projects/proj-1?tab=tasks-list']) }
    );

    expect(resetPinnedTabInitialized).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(result.current).toBe(true);
    });

    expect(mocks.loadProjectMetadata).toHaveBeenCalledWith(mocks.dispatch, 'proj-1', true, false);
    expect(mocks.resolveProjectGroupBy).toHaveBeenCalled();
    expect(mocks.startInitialTaskListLoad).toHaveBeenCalledWith(
      mocks.dispatch,
      expect.objectContaining({
        projectId: 'proj-1',
        tab: 'tasks-list',
        hasTaskDeepLink: false,
      })
    );
  });

  it('redirects with forbidden error message on 403 result', async () => {
    mocks.classifyProjectLoadResult.mockReturnValue({
      kind: 'redirect',
      error: 'forbidden',
      serverMessage: 'No access to project',
    });

    const { result } = renderHook(
      () =>
        useProjectInitialization({
          projectId: 'proj-403',
          currentSession: baseSession,
          authService: { setCurrentSession: mocks.setCurrentSession },
          resetPinnedTabInitialized: vi.fn(),
        }),
      { wrapper: createWrapper(['/worklenz/projects/proj-403']) }
    );

    await waitFor(() => {
      expect(mocks.navigate).toHaveBeenCalledWith('/worklenz/projects');
    });

    expect(mocks.messageError).toHaveBeenCalledWith('No access to project');
    expect(result.current).toBe(false);
  });

  it('redirects with generic failure message on failed load result', async () => {
    mocks.classifyProjectLoadResult.mockReturnValue({
      kind: 'redirect',
      error: 'failed',
    });

    renderHook(
      () =>
        useProjectInitialization({
          projectId: 'proj-err',
          currentSession: baseSession,
          authService: { setCurrentSession: mocks.setCurrentSession },
          resetPinnedTabInitialized: vi.fn(),
        }),
      { wrapper: createWrapper(['/worklenz/projects/proj-err']) }
    );

    await waitFor(() => {
      expect(mocks.navigate).toHaveBeenCalledWith('/worklenz/projects');
    });

    expect(mocks.messageError).toHaveBeenCalledWith('Failed to load project');
  });

  it('ignores stale metadata response when projectId changes mid-flight', async () => {
    let resolveFirst!: (value: PromiseSettledResult<unknown>[]) => void;
    const firstPromise = new Promise<PromiseSettledResult<unknown>[]>(resolve => {
      resolveFirst = resolve;
    });

    mocks.loadProjectMetadata
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce([{ status: 'fulfilled', value: { payload: { id: 'proj-2' } } }]);

    const resetPinnedTabInitialized = vi.fn();
    const initialProps: UseProjectInitializationOptions = {
      projectId: 'proj-1',
      currentSession: baseSession,
      authService: { setCurrentSession: mocks.setCurrentSession },
      resetPinnedTabInitialized,
    };

    const { result, rerender } = renderHook(
      (props: UseProjectInitializationOptions) => useProjectInitialization(props),
      {
        initialProps,
        wrapper: createWrapper(['/worklenz/projects/proj-1?tab=board']),
      }
    );

    rerender({ ...initialProps, projectId: 'proj-2' });

    await waitFor(() => {
      expect(result.current).toBe(true);
    });

    await act(async () => {
      resolveFirst([{ status: 'rejected', reason: 'late' }]);
      await Promise.resolve();
    });

    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('updates session on auth refresh and reloads when team_id changes', async () => {
    const reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload: reloadSpy },
    });

    const refreshedUser = { id: 'user-1', team_id: 'team-2' } as ILocalSession;
    mocks.verifyAuthResult = Promise.resolve({ authenticated: true, user: refreshedUser });

    renderHook(
      () =>
        useProjectInitialization({
          projectId: 'proj-1',
          currentSession: baseSession,
          authService: { setCurrentSession: mocks.setCurrentSession },
          resetPinnedTabInitialized: vi.fn(),
        }),
      { wrapper: createWrapper(['/worklenz/projects/proj-1?tab=board']) }
    );

    await waitFor(() => {
      expect(mocks.setCurrentSession).toHaveBeenCalledWith(refreshedUser);
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('defers unmount cleanup via setTimeout(0) and cleans up when leaving project route', async () => {
    vi.useFakeTimers();

    const { unmount } = renderHook(
      () =>
        useProjectInitialization({
          projectId: undefined,
          currentSession: baseSession,
          authService: { setCurrentSession: mocks.setCurrentSession },
          resetPinnedTabInitialized: vi.fn(),
        }),
      { wrapper: createWrapper(['/worklenz/projects']) }
    );

    // Path-leave cleanup ran immediately on /worklenz/projects
    const initialCalls = mocks.dispatch.mock.calls.length;
    expect(initialCalls).toBeGreaterThan(0);

    unmount();
    expect(mocks.dispatch.mock.calls.length).toBe(initialCalls);

    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(mocks.dispatch.mock.calls.length).toBeGreaterThan(initialCalls);
  });
});
