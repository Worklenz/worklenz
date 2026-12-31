import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SocketEvents } from '@/shared/socket-events';
import { useProjectSocketEvents } from './useProjectSocketEvents';

interface MockSocket {
  emit: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  off: ReturnType<typeof vi.fn>;
  trigger: (event: string, ...args: unknown[]) => void;
  hasListener: (event: string) => boolean;
}

const createMockSocket = (): MockSocket => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(handler);
  });

  const off = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    listeners.get(event)?.delete(handler);
  });

  return {
    emit: vi.fn(),
    on,
    off,
    trigger: (event: string, ...args: unknown[]) => {
      for (const handler of Array.from(listeners.get(event) ?? [])) {
        handler(...args);
      }
    },
    hasListener: (event: string) => (listeners.get(event)?.size ?? 0) > 0,
  };
};

const mocks = vi.hoisted(() => ({
  socket: null as MockSocket | null,
  dispatch: vi.fn(),
  alertInfo: vi.fn(),
  messageWarning: vi.fn(),
  getProject: vi.fn((projectId: string) => ({ type: 'project/getProject', payload: projectId })),
  clearProjectAccessForId: vi.fn((projectId: string) => ({
    type: 'project/clearProjectAccessForId',
    payload: projectId,
  })),
  setStatusCategoryOrder: vi.fn((order: string[]) => ({
    type: 'project/setStatusCategoryOrder',
    payload: order,
  })),
  invalidateTags: vi.fn((tags: unknown) => ({
    type: 'projectsApi/invalidateTags',
    payload: tags,
  })),
  updateQueryData: vi.fn(
    (
      endpoint: string,
      arg: string,
      updater: (draft: { body?: { status_category_order?: string[] } }) => void
    ) => {
      const draft = { body: { status_category_order: [] as string[] } };
      updater(draft);
      return { type: 'projectsApi/updateQueryData', payload: { endpoint, arg, draft } };
    }
  ),
}));

vi.mock('@/features/projects/singleProject/saved-views/saved-views.slice', () => ({
  fetchSavedViews: (projectId: string) => ({ type: 'savedViews/fetch', payload: projectId }),
}));

vi.mock('@/features/roadmap/roadmap-layout.slice', () => ({
  fetchRoadmapLayout: (projectId: string) => ({ type: 'roadmapLayout/fetch', payload: projectId }),
}));

vi.mock('@/utils/subscription-utils', () => ({
  canUseFeature: (session: unknown) => !!session,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: mocks.socket }),
}));

vi.mock('@/services/alerts/alertService', () => ({
  default: {
    info: mocks.alertInfo,
  },
}));

vi.mock('@/shared/antd-imports', () => ({
  message: {
    warning: mocks.messageWarning,
  },
}));

vi.mock('@/features/project/project.slice', () => ({
  getProject: mocks.getProject,
  clearProjectAccessForId: mocks.clearProjectAccessForId,
  setStatusCategoryOrder: mocks.setStatusCategoryOrder,
}));

vi.mock('@/api/projects/projects.v1.api.service', () => ({
  projectsApi: {
    util: {
      invalidateTags: mocks.invalidateTags,
      updateQueryData: mocks.updateQueryData,
    },
  },
}));

describe('useProjectSocketEvents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.socket = createMockSocket();
  });

  it('does nothing when socket or projectId is missing', () => {
    mocks.socket = null;
    const { rerender } = renderHook(
      ({ projectId }) => useProjectSocketEvents({ projectId, currentUserId: 'user-1' }),
      { initialProps: { projectId: 'proj-1' as string | undefined } }
    );

    mocks.socket = createMockSocket();
    rerender({ projectId: undefined });
    expect(mocks.socket.emit).not.toHaveBeenCalled();
    expect(mocks.socket.on).not.toHaveBeenCalled();
  });

  it('joins room on mount, rejoins on connect, and leaves + cleans up on unmount', () => {
    const socket = mocks.socket!;
    const { unmount } = renderHook(() =>
      useProjectSocketEvents({ projectId: 'proj-1', currentUserId: 'user-1' })
    );

    expect(socket.emit).toHaveBeenCalledWith(SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(), {
      type: 'join',
      id: 'proj-1',
    });
    expect(socket.hasListener('connect')).toBe(true);

    socket.trigger('connect');
    expect(socket.emit).toHaveBeenCalledTimes(2);
    expect(socket.emit).toHaveBeenLastCalledWith(
      SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(),
      { type: 'join', id: 'proj-1' }
    );

    unmount();
    expect(socket.hasListener('connect')).toBe(false);
    expect(socket.emit).toHaveBeenLastCalledWith(
      SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(),
      { type: 'leave', id: 'proj-1' }
    );
  });

  it('registers project info change handlers and removes them on unmount', () => {
    const socket = mocks.socket!;
    const { unmount } = renderHook(() =>
      useProjectSocketEvents({ projectId: 'proj-1', currentUserId: 'user-1' })
    );

    const notificationEvents: Array<[SocketEvents, string]> = [
      [SocketEvents.PROJECT_DATA_CHANGE, 'projectDataUpdatedDesc'],
      [SocketEvents.PROJECT_HEALTH_CHANGE, 'projectHealthUpdatedDesc'],
      [SocketEvents.PROJECT_STATUS_CHANGE, 'projectStatusUpdatedDesc'],
      [SocketEvents.PROJECT_START_DATE_CHANGE, 'projectDatesUpdatedDesc'],
      [SocketEvents.PROJECT_END_DATE_CHANGE, 'projectDatesUpdatedDesc'],
      [SocketEvents.PROJECT_CATEGORY_CHANGE, 'projectCategoryUpdatedDesc'],
    ];

    for (const [event, descKey] of notificationEvents) {
      expect(socket.hasListener(event.toString())).toBe(true);
      socket.trigger(event.toString());
      expect(mocks.alertInfo).toHaveBeenCalledWith('projectUpdated', descKey);
    }

    unmount();
    for (const [event] of notificationEvents) {
      expect(socket.hasListener(event.toString())).toBe(false);
    }
  });

  it('handles PROJECT_PERMISSION_CHANGED only when project matches and current user is affected', () => {
    const socket = mocks.socket!;
    renderHook(() => useProjectSocketEvents({ projectId: 'proj-1', currentUserId: 'user-1' }));

    // Mismatched project_id is ignored
    socket.trigger(SocketEvents.PROJECT_PERMISSION_CHANGED.toString(), {
      project_id: 'proj-other',
      affected_user_ids: ['user-1'],
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.messageWarning).not.toHaveBeenCalled();

    // Non-empty affected_user_ids excluding current user is ignored
    socket.trigger(SocketEvents.PROJECT_PERMISSION_CHANGED.toString(), {
      project_id: 'proj-1',
      affected_user_ids: ['user-2'],
    });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.messageWarning).not.toHaveBeenCalled();

    // Matching affected user reloads access & project and warns
    socket.trigger(SocketEvents.PROJECT_PERMISSION_CHANGED.toString(), {
      project_id: 'proj-1',
      affected_user_ids: ['user-1'],
    });
    expect(mocks.clearProjectAccessForId).toHaveBeenCalledWith('proj-1');
    expect(mocks.invalidateTags).toHaveBeenCalledWith([{ type: 'Projects', id: 'proj-1' }]);
    expect(mocks.getProject).toHaveBeenCalledWith('proj-1');
    expect(mocks.messageWarning).toHaveBeenCalledWith(
      'Your permissions on this project were updated. Reloading your view.'
    );

    // Missing/empty affected_user_ids treats listener as affected
    vi.clearAllMocks();
    socket.trigger(SocketEvents.PROJECT_PERMISSION_CHANGED.toString(), {
      project_id: 'proj-1',
      affected_user_ids: [],
    });
    expect(mocks.clearProjectAccessForId).toHaveBeenCalledWith('proj-1');
    expect(mocks.messageWarning).toHaveBeenCalledTimes(1);
  });

  it('validates and dispatches status category order changes', () => {
    const socket = mocks.socket!;
    renderHook(() => useProjectSocketEvents({ projectId: 'proj-1', currentUserId: 'user-1' }));

    const event = SocketEvents.PROJECT_STATUS_CATEGORY_ORDER_CHANGED.toString();

    socket.trigger(event, { project_id: 'proj-other', category_order: ['a', 'b', 'c'] });
    socket.trigger(event, { project_id: 'proj-1', category_order: ['a', 'b'] });
    socket.trigger(event, { project_id: 'proj-1', category_order: ['a', 2, 'c'] });
    expect(mocks.setStatusCategoryOrder).not.toHaveBeenCalled();

    socket.trigger(event, { project_id: 'proj-1', category_order: ['todo', 'doing', 'done'] });
    expect(mocks.setStatusCategoryOrder).toHaveBeenCalledWith(['todo', 'doing', 'done']);
    expect(mocks.updateQueryData).toHaveBeenCalledWith(
      'getProject',
      'proj-1',
      expect.any(Function)
    );
  });

  it('refetches Roadmap layout and tabs when they change, for this project only', () => {
    renderHook(() =>
      useProjectSocketEvents({
        projectId: 'proj-1',
        currentUserId: 'user-1',
        currentSession: { id: 'user-1' },
      })
    );
    const event = SocketEvents.ROADMAP_LAYOUT_CHANGED.toString();

    mocks.socket!.trigger(event, { project_id: 'other', kind: 'layout' });
    expect(mocks.dispatch).not.toHaveBeenCalled();

    mocks.socket!.trigger(event, { project_id: 'proj-1', kind: 'view' });
    expect(mocks.dispatch.mock.calls).toEqual([
      [{ type: 'savedViews/fetch', payload: 'proj-1' }],
    ]);
  });
});
