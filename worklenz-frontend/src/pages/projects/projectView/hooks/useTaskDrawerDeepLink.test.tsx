import React from 'react';
import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTaskDrawerDeepLink, type UseTaskDrawerDeepLinkOptions } from './useTaskDrawerDeepLink';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  setSelectedTaskId: vi.fn((id: string) => ({ type: 'taskDrawer/setSelectedTaskId', payload: id })),
  setShowTaskDrawer: vi.fn((show: boolean) => ({
    type: 'taskDrawer/setShowTaskDrawer',
    payload: show,
  })),
  setTargetDrawerTab: vi.fn((tab: string) => ({
    type: 'taskDrawer/setTargetDrawerTab',
    payload: tab,
  })),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/features/task-drawer/task-drawer.slice', () => ({
  setSelectedTaskId: mocks.setSelectedTaskId,
  setShowTaskDrawer: mocks.setShowTaskDrawer,
  setTargetDrawerTab: mocks.setTargetDrawerTab,
}));

const createWrapper = (initialEntries: string[]) => {
  const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
  );
  return Wrapper;
};

describe('useTaskDrawerDeepLink', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not open drawer until both taskId and isInitialized are truthy', () => {
    const { rerender } = renderHook(
      (props: UseTaskDrawerDeepLinkOptions) => useTaskDrawerDeepLink(props),
      {
        initialProps: { taskId: '', isInitialized: true },
        wrapper: createWrapper(['/worklenz/projects/proj-1']),
      }
    );

    expect(mocks.dispatch).not.toHaveBeenCalled();

    rerender({ taskId: 'task-1', isInitialized: false });
    expect(mocks.dispatch).not.toHaveBeenCalled();

    rerender({ taskId: 'task-1', isInitialized: true });
    expect(mocks.setSelectedTaskId).toHaveBeenCalledWith('task-1');
    expect(mocks.setShowTaskDrawer).toHaveBeenCalledWith(true);
    expect(mocks.setTargetDrawerTab).not.toHaveBeenCalled();
  });

  it('dispatches valid drawer_tab deep-links (info, timeLog, activityLog)', () => {
    renderHook(() => useTaskDrawerDeepLink({ taskId: 'task-9', isInitialized: true }), {
      wrapper: createWrapper(['/worklenz/projects/proj-1?task=task-9&drawer_tab=timeLog']),
    });

    expect(mocks.setSelectedTaskId).toHaveBeenCalledWith('task-9');
    expect(mocks.setShowTaskDrawer).toHaveBeenCalledWith(true);
    expect(mocks.setTargetDrawerTab).toHaveBeenCalledWith('timeLog');
  });

  it('ignores unsupported drawer_tab values', () => {
    renderHook(() => useTaskDrawerDeepLink({ taskId: 'task-9', isInitialized: true }), {
      wrapper: createWrapper(['/worklenz/projects/proj-1?task=task-9&drawer_tab=unknown']),
    });

    expect(mocks.setSelectedTaskId).toHaveBeenCalledWith('task-9');
    expect(mocks.setShowTaskDrawer).toHaveBeenCalledWith(true);
    expect(mocks.setTargetDrawerTab).not.toHaveBeenCalled();
  });
});
