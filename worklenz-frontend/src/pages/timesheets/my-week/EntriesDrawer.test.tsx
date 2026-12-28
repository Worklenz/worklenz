import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { TimesheetsPage } from '../TimesheetsPage';
import {
  makeWeek,
  okCapabilities,
  okEntry,
  refusedEntry,
  renderTimesheets,
  stubTimesheetApi,
} from '@/features/timesheets/test-support';
import { refetchDebounce } from '@/features/timesheets/useCellSaver';
import type { IMyTimesheetWeek, ITimesheetLogEntry } from '@/types/timesheets/timesheets.types';

vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  ensureCsrfToken: async () => 'token',
}));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => ({ id: 'u1' }) }),
}));

// AntD drawers and pickers are slow under jsdom.
vi.setConfig({ testTimeout: 30000 });

const H = 3600;
const entry = (
  id: string,
  from: string,
  to: string,
  seconds: number,
  description: string | null
): ITimesheetLogEntry => ({
  id,
  date: '2026-12-14',
  start: `2026-12-14T${from}:00+05:30`,
  end: `2026-12-14T${to}:00+05:30`,
  seconds,
  description,
});
const morning = entry('l1', '09:00', '11:00', 2 * H, 'Wrote the parser');
const afternoon = entry('l2', '14:00', '15:00', H, null);

const week = (overrides: Partial<IMyTimesheetWeek> = {}, logs = [morning, afternoon]) =>
  makeWeek({
    grid: [
      {
        taskId: 't1',
        taskName: 'Build it',
        billable: true,
        projectId: 'p1',
        projectName: 'Alpha',
        projectColor: '#123456',
        teamId: 'another-team',
        teamName: null,
        seconds: { '2026-12-14': 3 * H },
        entries: { '2026-12-14': logs.length },
        logs,
        totalSeconds: 3 * H,
      },
    ],
    ...overrides,
  });

type Handlers = Parameters<typeof stubTimesheetApi>[0];

const open = async (current: IMyTimesheetWeek, handlers: Handlers = {}) => {
  const fetchMock = stubTimesheetApi({
    capabilities: okCapabilities(),
    week: () =>
      new Response(JSON.stringify({ done: true, body: current }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    entries: okEntry,
    ...handlers,
  });
  const view = await renderTimesheets(<TimesheetsPage />);
  await screen.findByRole('table');
  return { fetchMock, ...view };
};

const openDrawer = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Entries for Build it, Mon 14 Dec' }));
  return screen.findByRole('dialog');
};

const requests = (fetchMock: ReturnType<typeof stubTimesheetApi>) =>
  fetchMock.mock.calls.map(call => call[0] as Request);
const writes = async (fetchMock: ReturnType<typeof stubTimesheetApi>) =>
  Promise.all(
    requests(fetchMock)
      .filter(request => request.url.includes('/my/entries'))
      .map(async request => ({
        method: request.method,
        path: new URL(request.url).pathname.replace(/^.*\/timesheets/, ''),
        body: request.method === 'DELETE' ? undefined : await request.clone().json(),
      }))
  );
const weekGets = (fetchMock: ReturnType<typeof stubTimesheetApi>) =>
  requests(fetchMock).filter(
    request => request.method === 'GET' && request.url.includes('/timesheets/my')
  ).length;

beforeEach(() => {
  refetchDebounce.ms = 50;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('entries drawer', () => {
  it('lists the entries of that task and day with time, duration and description', async () => {
    await open(week());
    const drawer = await openDrawer();
    expect(drawer).toHaveTextContent('Build it · Mon 14 Dec');
    const items = within(within(drawer).getByRole('list', { name: 'Time entries' })).getAllByRole(
      'listitem'
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('09:00 – 11:00');
    expect(items[0]).toHaveTextContent('2 hrs');
    expect(items[0]).toHaveTextContent('Wrote the parser');
    expect(items[1]).toHaveTextContent('14:00 – 15:00');
  });

  it('also opens from the entry count', async () => {
    await open(week());
    await userEvent.click(screen.getByRole('button', { name: '2 entries' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Build it · Mon 14 Dec');
  });

  it('adds an entry with the task and day filled in, then refetches', async () => {
    const { fetchMock } = await open(week());
    const drawer = await openDrawer();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add entry' }));
    expect(within(drawer).getByLabelText('Start date')).toHaveValue('2026-12-14');
    expect(within(drawer).getByLabelText('End date')).toHaveValue('2026-12-14');
    await userEvent.type(within(drawer).getByLabelText('Description'), 'Review');
    const before = weekGets(fetchMock);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(weekGets(fetchMock)).toBe(before + 1));
    expect(await writes(fetchMock)).toEqual([
      {
        method: 'POST',
        path: '/my/entries',
        body: {
          taskId: 't1',
          description: 'Review',
          start: '2026-12-14T09:00',
          end: '2026-12-14T09:30',
        },
      },
    ]);
  });

  it('edits only what changed: a new duration moves the end, then refetches', async () => {
    const { fetchMock } = await open(week());
    const drawer = await openDrawer();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Edit 09:00 – 11:00' }));
    const hours = within(drawer).getByLabelText('Duration (hours)');
    await userEvent.clear(hours);
    await userEvent.type(hours, '3');
    expect(within(drawer).getByLabelText('End time')).toHaveValue('12:00');
    const before = weekGets(fetchMock);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(weekGets(fetchMock)).toBe(before + 1));
    expect(await writes(fetchMock)).toEqual([
      {
        method: 'PATCH',
        path: '/my/entries/l1',
        body: { start: '2026-12-14T09:00', end: '2026-12-14T12:00' },
      },
    ]);
  });

  it('a description edit leaves the time out of the request', async () => {
    const { fetchMock } = await open(week());
    const drawer = await openDrawer();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Edit 14:00 – 15:00' }));
    await userEvent.type(within(drawer).getByLabelText('Description'), 'Notes');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await writes(fetchMock)).toEqual([
        { method: 'PATCH', path: '/my/entries/l2', body: { description: 'Notes' } },
      ])
    );
  });

  it('cannot save a zero duration', async () => {
    await open(week());
    const drawer = await openDrawer();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Edit 14:00 – 15:00' }));
    await userEvent.clear(within(drawer).getByLabelText('Duration (hours)'));
    expect(within(drawer).getByRole('alert')).toHaveTextContent('The end must be after the start.');
    expect(within(drawer).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('deletes after a confirmation, then refetches', async () => {
    const { fetchMock } = await open(week());
    const drawer = await openDrawer();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Delete 09:00 – 11:00' }));
    expect(await writes(fetchMock)).toEqual([]);
    const before = weekGets(fetchMock);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(weekGets(fetchMock)).toBe(before + 1));
    expect(await writes(fetchMock)).toEqual([
      { method: 'DELETE', path: '/my/entries/l1', body: undefined },
    ]);
    expect(within(drawer).queryByText('Wrote the parser')).not.toBeInTheDocument();
  });

  it('shows why the API refused a save and keeps the form', async () => {
    await open(week(), {
      entries: refusedEntry(
        400,
        'DAILY_TIME_LIMIT_EXCEEDED',
        'Daily time limit of 24 hours exceeded.'
      ),
    });
    const drawer = await openDrawer();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add entry' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    expect(await within(drawer).findByRole('alert')).toHaveTextContent(
      'Daily time limit of 24 hours exceeded.'
    );
    expect(within(drawer).getByLabelText('Start time')).toHaveValue('09:00');
  });

  it('is read-only in a locked week and says so', async () => {
    await open(week({ status: 'submitted', editable: false }));
    const drawer = await openDrawer();
    expect(drawer).toHaveTextContent('This week is locked. Refresh to see its status.');
    expect(drawer).toHaveTextContent('Wrote the parser');
    expect(
      within(drawer).queryByRole('button', { name: /^(Edit|Delete|Add entry)/ })
    ).not.toBeInTheDocument();
  });
});

describe('entries drawer accessibility', () => {
  it('has no violations with the list and with the form open', async () => {
    await open(week());
    const drawer = await openDrawer();
    expect(await axe(drawer)).toHaveNoViolations();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add entry' }));
    expect(await axe(drawer)).toHaveNoViolations();
  });

  it('has no violations when read-only', async () => {
    await open(week({ status: 'approved', editable: false }));
    expect(await axe(await openDrawer())).toHaveNoViolations();
  });
});
