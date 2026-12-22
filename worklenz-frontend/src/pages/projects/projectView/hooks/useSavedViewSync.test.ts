import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  applied: true as boolean,
  track: vi.fn(),
  enterSavedView: vi.fn((payload: unknown) => ({ type: 'savedViews/enter', payload })),
  exitSavedView: vi.fn((payload: unknown) => ({ type: 'savedViews/exit', payload })),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: mocks.track }),
}));

vi.mock('@/features/projects/singleProject/saved-views/saved-views.slice', () => ({
  enterSavedView: mocks.enterSavedView,
  exitSavedView: mocks.exitSavedView,
}));

import { evt_saved_view_apply, evt_saved_view_delete } from '@/shared/worklenz-analytics-events';
import { useSavedViewSync, type UseSavedViewSyncParams } from './useSavedViewSync';

const makeSavedView = (id: string): IProjectSavedView => ({
  id,
  project_id: 'proj-1',
  name: 'View',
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

describe('useSavedViewSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.applied = true;
    mocks.dispatch.mockImplementation(() => ({
      unwrap: () => Promise.resolve(mocks.applied),
    }));
  });

  const baseProps = (overrides: Partial<UseSavedViewSyncParams> = {}): UseSavedViewSyncParams => ({
    projectId: 'proj-1',
    activeTab: 'tasks-list',
    isInitialized: true,
    savedViews: [makeSavedView('view-1')],
    activeSavedViewId: null,
    handleTabChange: vi.fn(),
    ...overrides,
  });

  it('does not dispatch before initialization or without projectId', () => {
    renderHook(() =>
      useSavedViewSync(baseProps({ isInitialized: false, activeTab: 'view:view-1' }))
    );
    renderHook(() =>
      useSavedViewSync(baseProps({ projectId: undefined, activeTab: 'view:view-1' }))
    );

    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('enters a saved view when activeTab points to an existing view not yet active', () => {
    renderHook(() => useSavedViewSync(baseProps({ activeTab: 'view:view-1' })));

    expect(mocks.enterSavedView).toHaveBeenCalledWith({
      projectId: 'proj-1',
      viewId: 'view-1',
    });
  });

  it('tracks saved_view_apply only when the view was fully applied', async () => {
    renderHook(() => useSavedViewSync(baseProps({ activeTab: 'view:view-1' })));
    await waitFor(() => expect(mocks.track).toHaveBeenCalledWith(evt_saved_view_apply, { scope: 'project_tasks' }));

    mocks.track.mockClear();
    mocks.applied = false;
    renderHook(() => useSavedViewSync(baseProps({ activeTab: 'view:view-1' })));
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it('does not re-enter when activeSavedViewId already matches or view is missing', () => {
    renderHook(() =>
      useSavedViewSync(baseProps({ activeTab: 'view:view-1', activeSavedViewId: 'view-1' }))
    );
    renderHook(() => useSavedViewSync(baseProps({ activeTab: 'view:missing' })));

    expect(mocks.enterSavedView).not.toHaveBeenCalled();
    expect(mocks.exitSavedView).not.toHaveBeenCalled();
  });

  it('exits saved view when switching to a non-saved-view tab and sets refetch based on tasks-list', () => {
    const { rerender } = renderHook((props: UseSavedViewSyncParams) => useSavedViewSync(props), {
      initialProps: baseProps({ activeTab: 'tasks-list', activeSavedViewId: 'view-1' }),
    });

    expect(mocks.exitSavedView).toHaveBeenCalledWith({ projectId: 'proj-1', refetch: true });

    mocks.exitSavedView.mockClear();
    rerender(baseProps({ activeTab: 'board', activeSavedViewId: 'view-1' }));
    expect(mocks.exitSavedView).toHaveBeenCalledWith({ projectId: 'proj-1', refetch: false });
  });

  it('switches to tasks-list when the currently open saved view is deleted', () => {
    const handleTabChange = vi.fn();
    const { result } = renderHook(() =>
      useSavedViewSync(baseProps({ activeTab: 'view:view-1', handleTabChange }))
    );

    act(() => {
      result.current('view-2');
    });
    expect(handleTabChange).not.toHaveBeenCalled();

    act(() => {
      result.current('view-1');
    });
    expect(handleTabChange).toHaveBeenCalledWith('tasks-list');
    expect(mocks.track).toHaveBeenCalledWith(evt_saved_view_delete, { scope: 'project_tasks' });
  });
});
