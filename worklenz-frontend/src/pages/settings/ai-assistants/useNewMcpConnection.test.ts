import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';
import { CONNECTION_CHECK_INTERVAL_MS, useNewMcpConnection } from './useNewMcpConnection';

const row = (id: string) => ({ id, client_name: id, scopes: ['read'] }) as IMcpConnection;

const tick = () => act(() => vi.advanceTimersByTimeAsync(CONNECTION_CHECK_INTERVAL_MS));

describe('useNewMcpConnection', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reports only a connection that appears after watching began', async () => {
    const fetchConnections = vi.fn().mockResolvedValue([row('old')]);
    const { result } = renderHook(() => useNewMcpConnection(true, fetchConnections));

    await tick();
    expect(result.current).toBeNull();

    fetchConnections.mockResolvedValue([row('new'), row('old')]);
    await tick();
    expect(result.current?.id).toBe('new');
  });

  it('reports a connection approved before the first check finished', async () => {
    const listed = [row('old')];
    const fetchConnections = vi.fn().mockResolvedValue([row('new'), row('old')]);
    const { result } = renderHook(() => useNewMcpConnection(true, fetchConnections, listed));

    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(result.current?.id).toBe('new');
  });

  it('keeps its starting point when the page list updates', async () => {
    const fetchConnections = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue([row('new'), row('old')]);
    const { result, rerender } = renderHook(
      ({ listed }) => useNewMcpConnection(true, fetchConnections, listed),
      { initialProps: { listed: [row('old')] } }
    );
    await act(() => vi.advanceTimersByTimeAsync(0));

    rerender({ listed: [row('new'), row('old')] });
    await tick();

    expect(result.current?.id).toBe('new');
  });

  it('keeps the earlier list when a check fails', async () => {
    const fetchConnections = vi.fn().mockResolvedValue([row('old')]);
    const { result } = renderHook(() => useNewMcpConnection(true, fetchConnections));
    await tick();

    fetchConnections.mockResolvedValueOnce(null);
    await tick();
    fetchConnections.mockResolvedValue([row('new'), row('old')]);
    await tick();

    expect(result.current?.id).toBe('new');
  });

  it('does not check while the tab is hidden, and checks when the user returns', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const fetchConnections = vi.fn().mockResolvedValue([]);
    renderHook(() => useNewMcpConnection(true, fetchConnections));
    await tick();
    const checks = fetchConnections.mock.calls.length;

    hidden.mockReturnValue(true);
    await tick();
    expect(fetchConnections).toHaveBeenCalledTimes(checks);

    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchConnections).toHaveBeenCalledTimes(checks + 1);
  });

  it('forgets the result and stops checking once the guide closes', async () => {
    const fetchConnections = vi.fn().mockResolvedValue([]);
    const { result, rerender } = renderHook(
      ({ active }) => useNewMcpConnection(active, fetchConnections),
      { initialProps: { active: true } }
    );
    await tick();
    fetchConnections.mockResolvedValue([row('new')]);
    await tick();

    rerender({ active: false });
    const checks = fetchConnections.mock.calls.length;
    await tick();

    expect(result.current).toBeNull();
    expect(fetchConnections).toHaveBeenCalledTimes(checks);
  });

  it('reports an existing connection when its tokens or scopes refresh while watching', async () => {
    const initial = {
      ...row('existing'),
      access_token_expires_at: '2026-12-11T10:00:00.000Z',
      refresh_token_expires_at: '2026-12-18T10:00:00.000Z',
    };
    const refreshed = {
      ...initial,
      access_token_expires_at: '2026-12-11T11:00:00.000Z',
    };
    const fetchConnections = vi.fn().mockResolvedValue([refreshed]);
    const { result } = renderHook(() => useNewMcpConnection(true, fetchConnections, [initial]));

    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(result.current?.id).toBe('existing');
  });
});
