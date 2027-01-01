import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLIENT_PORTAL_SOCKET } from '@/shared/client-portal-socket';
import { clientPortalV2Api } from '@/store/api-v2';
import { useClientPortalRealtimeSync } from '../useClientPortalRealtimeSync';

const handlers: Record<string, (payload?: unknown) => void> = {};
const socket = { connected: true, emit: vi.fn(), off: vi.fn(), on: (event: string, handler: () => void) => { handlers[event] = handler; } };
const dispatch = vi.fn();
vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket }) }));
vi.mock('react-redux', async original => ({ ...(await original<object>()), useDispatch: () => dispatch }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => 'token' }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  ['the settings change', CLIENT_PORTAL_SOCKET.DATA_UPDATED, { type: 'settings' }],
  ['the connection comes back', 'connect', undefined],
])('asks again what this person gets when %s', (_when, event, payload) => {
  const invalidate = vi.spyOn(clientPortalV2Api.util, 'invalidateTags');
  renderHook(() => useClientPortalRealtimeSync());
  act(() => {
    handlers[event](payload);
    vi.advanceTimersByTime(300);
  });
  expect(invalidate).toHaveBeenCalledWith(expect.arrayContaining(['V2Me', 'V2Projects']));
});
