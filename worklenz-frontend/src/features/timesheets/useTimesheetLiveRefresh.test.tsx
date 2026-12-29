import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';

vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  ensureCsrfToken: async () => 'token',
}));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => ({ id: 'u1' }) }),
}));

import { TimesheetsPage } from '@/pages/timesheets/TimesheetsPage';
import { SocketEvents } from '@/shared/socket-events';
import {
  fakeSocket,
  makeDetail,
  makeQueue,
  makeRow,
  makeWeek,
  okCapabilities,
  renderTimesheets,
  stubTimesheetApi,
} from './test-support';

vi.setConfig({ testTimeout: 30000 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ok = (body: unknown) =>
  new Response(JSON.stringify({ done: true, body }), {
    headers: { 'Content-Type': 'application/json' },
  });

const open = async (route: string) => {
  const gets: string[] = [];
  const socket = fakeSocket();
  stubTimesheetApi({
    capabilities: okCapabilities({ isApprover: true }),
    week: () => {
      gets.push('week');
      return ok(makeWeek());
    },
    approvals: request => {
      const path = new URL(request.url).pathname.split('/approvals')[1] ?? '';
      gets.push(path || 'queue');
      if (path === '/pending-count') return ok({ count: 1 });
      if (path.startsWith('/ts-')) return ok(makeDetail());
      return ok(makeQueue([makeRow()]));
    },
  });
  await renderTimesheets(<TimesheetsPage />, { route, socket });
  const count = (name: string) => gets.filter(get => get === name).length;
  const emit = () => socket.emit(SocketEvents.TIMESHEET_UPDATED.toString());
  return { count, emit };
};

describe('the timesheet socket event', () => {
  it('refetches the queue, the open drawer and the badge', async () => {
    const { count, emit } = await open('/worklenz/home/my-timesheet?tab=approvals&open=ts-mia');
    await screen.findByRole('dialog');
    await waitFor(() => expect(count('/ts-mia') && count('queue')).toBe(1));
    const badge = count('/pending-count');

    emit();

    await waitFor(() => {
      expect(count('queue')).toBe(2);
      expect(count('/ts-mia')).toBe(2);
      expect(count('/pending-count')).toBe(badge + 1);
    });
  });

  it('refetches the My week grid', async () => {
    const { count, emit } = await open('/worklenz/home/my-timesheet');
    await screen.findByRole('tab', { name: 'My week' });
    await waitFor(() => expect(count('week')).toBe(1));

    emit();

    await waitFor(() => expect(count('week')).toBe(2));
  });
});
