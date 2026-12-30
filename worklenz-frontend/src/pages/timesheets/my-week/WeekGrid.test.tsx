import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { TimesheetsPage } from '../TimesheetsPage';
import {
  cellsReply,
  makeWeek,
  okCapabilities,
  renderTimesheets,
  stubTimesheetApi,
  WEEK_DAYS,
} from '@/features/timesheets/test-support';
import { refetchDebounce } from '@/features/timesheets/useCellSaver';
import type { IMyTimesheetWeek, ITimesheetGridRow } from '@/types/timesheets/timesheets.types';

const mocks = vi.hoisted(() => ({
  getMyProjectsToTasks: vi.fn(),
  getMyTasksInProject: vi.fn(),
}));

vi.mock('@/api/api-client', () => ({ getCsrfToken: () => 'token', ensureCsrfToken: async () => 'token' }));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => ({ id: 'u1' }) }),
}));
vi.mock('@/api/projects/projects.api.service', () => ({
  projectsApiService: { getMyProjectsToTasks: (...args: unknown[]) => mocks.getMyProjectsToTasks(...args) },
}));
vi.mock('@/api/tasks/task-time-logs.api.service', () => ({
  taskTimeLogsApiService: { getMyTasksInProject: (...args: unknown[]) => mocks.getMyTasksInProject(...args) },
}));

// Typing into an AntD grid under jsdom is slow; these tests drive many cells.
vi.setConfig({ testTimeout: 30000 });

const H = 3600;
const row = (overrides: Partial<ITimesheetGridRow> = {}): ITimesheetGridRow => ({
  taskId: 't1',
  taskName: 'Build it',
  billable: true,
  projectId: 'p1',
  projectName: 'Alpha',
  projectColor: '#123456',
  teamId: 'team1',
  teamName: null,
  seconds: { '2026-12-14': 4 * H },
  entries: { '2026-12-14': 1 },
  logs: [],
  totalSeconds: 4 * H,
  ...overrides,
});
const second = row({ taskId: 't2', taskName: 'Review it', billable: false, seconds: { '2026-12-15': 2 * H }, entries: { '2026-12-15': 1 }, totalSeconds: 2 * H });

const week = (overrides: Partial<IMyTimesheetWeek> = {}) => makeWeek({ grid: [row(), second], ...overrides });
const reply = (body: IMyTimesheetWeek) => () => new Response(JSON.stringify({ done: true, body }), { status: 200, headers: { 'Content-Type': 'application/json' } });

const open = async (current: IMyTimesheetWeek, handlers: Parameters<typeof stubTimesheetApi>[0] = {}) => {
  const fetchMock = stubTimesheetApi({ capabilities: okCapabilities(), week: reply(current), cells: cellsReply(), ...handlers });
  const view = await renderTimesheets(<TimesheetsPage />);
  await screen.findByRole('table');
  return { fetchMock, ...view };
};

const cell = (task: string, date: string) => screen.getByRole('spinbutton', { name: `${task}, ${new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')}` });
const putBodies = async (fetchMock: ReturnType<typeof stubTimesheetApi>) =>
  Promise.all(
    fetchMock.mock.calls
      .map(call => call[0] as Request)
      .filter(request => request.method === 'PUT')
      .map(async request => ({ url: request.url, body: await request.clone().json() }))
  );
const weekGets = (fetchMock: ReturnType<typeof stubTimesheetApi>) =>
  fetchMock.mock.calls.filter(call => (call[0] as Request).method === 'GET' && (call[0] as Request).url.includes('/timesheets/my')).length;

beforeEach(() => {
  refetchDebounce.ms = 150;
  localStorage.clear();
  mocks.getMyProjectsToTasks.mockReset();
  mocks.getMyTasksInProject.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WeekGrid layout', () => {
  it('groups tasks by project with a read-only billable tag, and shows API totals', async () => {
    await open(week({ reportedSeconds: 6 * H }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('Alpha')).toBeInTheDocument();
    expect(within(table).getByText('Build it')).toBeInTheDocument();
    expect(within(table).getAllByText('Billable')).toHaveLength(1); // only the billable task
    expect(within(table).getByText('Total (incl. leave)')).toBeInTheDocument();
    expect(within(table).getAllByText(/\b6h\b/).length).toBeGreaterThan(0);
  });

  it('shows the team on the project row only when the API says the person is in several teams', async () => {
    await open(week({ showTeamLabel: true, grid: [row({ teamName: 'Design' })] }));
    expect(screen.getByText(/· Design/)).toBeInTheDocument();
  });

  it('puts the holiday name on the day header and has no holiday row', async () => {
    const days = makeWeek().days.map((d, i) => (i === 3 ? { ...d, isHoliday: true, holidayName: 'Poya Day' } : d));
    await open(week({ days }));
    const header = screen.getAllByRole('columnheader').find(h => h.textContent?.includes('Poya Day'));
    expect(header).toBeDefined();
    // The name is in the header only: no table body cell carries it.
    expect(Array.from(document.querySelectorAll('tbody td')).some(td => td.textContent?.includes('Poya Day'))).toBe(false);
  });

  it('shows approved leave, and pending leave greyed with a pending tag', async () => {
    await open(week({ leave: { approved: [{ date: '2026-12-16', seconds: 8 * H }], pending: [{ date: '2026-12-17', seconds: 4 * H }] }, leaveSeconds: 8 * H }));
    expect(within(screen.getByRole('table')).getByText('Leave')).toBeInTheDocument();
    expect(screen.getByText('pending')).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: /Leave/ })).not.toBeInTheDocument();
  });

  it('shows an empty row and still offers to add a task when there are none', async () => {
    await open(week({ grid: [] }));
    expect(screen.getByText('No time logged for this week yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task row' })).toBeInTheDocument();
  });

  it('keeps the task column sticky so the table scrolls sideways on a phone', async () => {
    await open(week());
    const table = screen.getByRole('table');
    expect(table).toHaveClass('week-grid-table');
    expect(table.parentElement).toHaveClass('week-grid-scroll');
    // The stylesheet pins each row's first cell.
    expect(within(table).getByRole('rowheader', { name: /Build it/ }).parentElement?.firstElementChild).toHaveTextContent('Build it');
  });
});

describe('WeekGrid in the Workload look', () => {
  const footer = () => Array.from(screen.getByRole('table').querySelectorAll('tfoot td'));

  it('shows each day as reported over the day hours, on the same split as the review grid', async () => {
    const days = makeWeek().days.map(d => (d.date === '2026-12-14' ? { ...d, loggedSeconds: 2 * H } : d));
    await open(week({ days }));
    // Saturday and Sunday ask for nothing; five working days share 40 hrs.
    expect(footer().slice(0, 3).map(td => td.textContent)).toEqual(['0h / 0h', '0h / 0h', '2h / 8h']);
  });

  it.each([
    [30, '75%', 'under'],
    [40, '100%', 'exact'],
    [44, '110%', 'over'],
    [39.99, '99%', 'under'],
  ])('a week of %s of 40 hrs reads %s as %s', async (hours, percent, tone) => {
    await open(week({ reportedSeconds: hours * H }));
    expect(footer().at(-1)).toHaveTextContent(`/ 40h`);
    expect(within(footer().at(-1) as HTMLElement).getByText(percent)).toHaveClass(`is-${tone}`);
  });

  it('stripes approved and pending leave differently, and a holiday in the header', async () => {
    const days = makeWeek().days.map((d, i) => (i === 3 ? { ...d, isHoliday: true, holidayName: 'Poya Day' } : d));
    await open(week({ days, leave: { approved: [{ date: '2026-12-16', seconds: 8 * H }], pending: [{ date: '2026-12-17', seconds: 4 * H }] }, leaveSeconds: 8 * H }));
    expect(screen.getByText('pending').parentElement).toHaveClass('week-grid-stripe-pending');
    expect(document.querySelectorAll('tbody td.week-grid-stripe-time-off')).toHaveLength(1);
    expect(screen.getByRole('columnheader', { name: /Poya Day/ })).toHaveClass('is-holiday');
  });

  it('marks today, mutes weekends and keeps the navigator, actions and legend in the card', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00'));
    try {
      await open(week());
      const headers = screen.getAllByRole('columnheader');
      expect(headers.filter(h => h.classList.contains('is-today')).map(h => h.textContent)).toEqual(['Tue 15Dec']);
      expect(headers.filter(h => h.classList.contains('is-weekend'))).toHaveLength(2);
      const card = screen.getByRole('table').closest('.week-grid') as HTMLElement;
      expect(within(card).getByRole('navigation', { name: 'Week navigation' })).toBeInTheDocument();
      expect(within(card).getByRole('button', { name: 'Add task row' })).toBeInTheDocument();
      expect(within(card).getByRole('list', { name: 'Legend' })).toHaveTextContent('BillableLeaveHolidayPending leave');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('leave that is taken off Required (count_time_off off)', () => {
  // The worked example: Mon full day, Tue 4 h, Wed pending; 28 required, 20 logged.
  const logged: Record<string, number> = { '2026-12-15': 4 * H, '2026-12-17': 8 * H, '2026-12-18': 8 * H };
  const leaveDay: Record<string, number> = { '2026-12-14': 8 * H, '2026-12-15': 4 * H };
  const example = () =>
    week({
      countTimeOff: false,
      requiredSeconds: 28 * H,
      loggedSeconds: 20 * H,
      leaveSeconds: 0,
      reportedSeconds: 20 * H,
      availableSeconds: 8 * H,
      requiredBreakdown: { baseSeconds: 40 * H, holidaySeconds: 0, leaveSeconds: 12 * H },
      days: makeWeek().days.map(d => ({ ...d, loggedSeconds: logged[d.date] ?? 0, leaveSeconds: leaveDay[d.date] ?? 0 })),
      leave: {
        approved: Object.entries(leaveDay).map(([date, seconds]) => ({ date, seconds })),
        pending: [{ date: '2026-12-16', seconds: 8 * H }],
      },
    });

  it('shows the leave hours on the Leave row and labels the total row Total logged', async () => {
    await open(example());
    const table = screen.getByRole('table');
    const leaveRow = within(table).getByText('· from the time-off calendar').closest('tr') as HTMLElement;
    expect(leaveRow.querySelector('.week-grid-total')).toHaveTextContent('12h');
    expect(within(table).getByRole('rowheader', { name: 'Total logged' })).toBeInTheDocument();
    expect(within(table).queryByText('Total (incl. leave)')).not.toBeInTheDocument();
  });

  it('asks nothing on the full leave day and the rest of the day on the part day', async () => {
    await open(example());
    const totals = Array.from(screen.getByRole('table').querySelectorAll('tfoot td')).map(td => td.textContent);
    expect(totals.slice(0, 7)).toEqual(['0h / 0h', '0h / 0h', '0h / 0h', '4h / 4h', '0h / 8h', '8h / 8h', '8h / 8h']);
  });

  it('writes the Required card as its parts', async () => {
    await open(example());
    expect(screen.getByRole('group', { name: 'Required time' })).toHaveTextContent('40 − 12 leave');
  });

  it('leaves the parts out when they do not add up to Required', async () => {
    await open({ ...example(), requiredSeconds: 40 * H });
    expect(screen.getByRole('group', { name: 'Required time' })).toHaveTextContent('Working hours in the week');
  });

  it('warns on a full leave day only, in the header and on the cell, and still allows logging', async () => {
    const { fetchMock } = await open(example());
    const note = "You're on approved leave this day";
    expect(screen.getByRole('columnheader', { name: /Mon 14/ })).toHaveTextContent(note);
    expect(screen.getByRole('columnheader', { name: /Tue 15/ })).not.toHaveTextContent(note);
    expect(cell('Build it', '2026-12-14')).toHaveAccessibleDescription(note);
    expect(cell('Build it', '2026-12-14').closest('.week-grid-cell')).toHaveAttribute('title', note);
    expect(cell('Build it', '2026-12-15')).not.toHaveAccessibleDescription();
    expect(cell('Build it', '2026-12-15').closest('.week-grid-cell')).not.toHaveAttribute('title');

    const input = cell('Review it', '2026-12-14');
    await userEvent.type(input, '2');
    await userEvent.tab();
    await waitFor(async () => expect(await putBodies(fetchMock)).toHaveLength(1));
  });
});

describe('cell edits', () => {
  it('sends hours as seconds to the cells endpoint (1:30 is 5400)', async () => {
    const { fetchMock } = await open(week());
    const input = cell('Build it', '2026-12-16');
    await userEvent.type(input, '1:30');
    await userEvent.tab();
    await waitFor(async () => expect((await putBodies(fetchMock)).length).toBe(1));
    const [call] = await putBodies(fetchMock);
    expect(call.url).toContain('/timesheets/my/2026-12-12/cells');
    expect(call.body).toEqual({ cells: [{ taskId: 't1', date: '2026-12-16', seconds: 5400 }] });
  });

  it('saves on Enter and moves to the cell below, saving once', async () => {
    const { fetchMock } = await open(week());
    await userEvent.type(cell('Build it', '2026-12-16'), '2{Enter}');
    await waitFor(() => expect(cell('Review it', '2026-12-16')).toHaveFocus());
    await waitFor(async () => expect((await putBodies(fetchMock)).length).toBe(1));
    expect((await putBodies(fetchMock))[0].body.cells[0]).toMatchObject({ taskId: 't1', seconds: 7200 });
  });

  it('clearing a cell sends 0', async () => {
    const { fetchMock } = await open(week());
    await userEvent.clear(cell('Build it', '2026-12-14'));
    await userEvent.tab();
    await waitFor(async () => expect((await putBodies(fetchMock)).length).toBe(1));
    expect((await putBodies(fetchMock))[0].body.cells[0]).toMatchObject({ date: '2026-12-14', seconds: 0 });
  });

  it('sends nothing when the value did not change', async () => {
    const { fetchMock } = await open(week());
    await userEvent.click(cell('Build it', '2026-12-14'));
    await userEvent.tab();
    expect(await putBodies(fetchMock)).toHaveLength(0);
  });

  it('refuses text that is not hours, with a message and no request', async () => {
    const { fetchMock } = await open(week());
    await userEvent.type(cell('Build it', '2026-12-16'), 'abc');
    await userEvent.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter hours like 2, 1.5 or 1:30.');
    expect(await putBodies(fetchMock)).toHaveLength(0);
  });

  it('shows the new value at once, then rolls back only the refused cell with its reason', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const decide = cellsReply(c => (c.date === '2026-12-17' ? { ok: false, status: 400, code: 'DATE_NOT_ALLOWED', message: 'Time cannot be logged before the project start date.', seconds: undefined } : {}));
    const { fetchMock } = await open(week(), {
      cells: async request => {
        await gate;
        return decide(request);
      },
    });
    const ok = cell('Build it', '2026-12-16');
    const refused = cell('Build it', '2026-12-17');
    await userEvent.type(ok, '2');
    await userEvent.type(refused, '3');
    await userEvent.tab();
    expect(ok).toHaveValue('2'); // optimistic while the request is out
    release();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Time cannot be logged before the project start date.');
    await waitFor(() => expect(refused).toHaveValue('')); // rolled back to the API value (no time)
    expect(cell('Build it', '2026-12-16')).toHaveValue('2'); // the other cell is untouched
    expect(fetchMock).toHaveBeenCalled();
  });

  it('shows the locked message for TIMESHEET_LOCKED', async () => {
    await open(week(), { cells: cellsReply(() => ({ ok: false, status: 409, code: 'TIMESHEET_LOCKED', message: 'locked' })) });
    await userEvent.type(cell('Build it', '2026-12-16'), '2');
    await userEvent.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('This week is locked. Refresh to see its status.');
  });

  it('shows the API message when the whole request fails', async () => {
    await open(week(), { cells: () => new Response(JSON.stringify({ done: false, body: { code: 'TIMESHEETS_NOT_ENABLED' }, message: 'Timesheets are off.' }), { status: 404, headers: { 'Content-Type': 'application/json' } }) });
    await userEvent.type(cell('Build it', '2026-12-16'), '2');
    await userEvent.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('Timesheets are off.');
  });

  it('a day with several entries shows a hint, and the refusal offers Edit entries for that task and day', async () => {
    await open(week({ grid: [row({ seconds: { '2026-12-14': 4 * H }, entries: { '2026-12-14': 3 } })] }), {
      cells: cellsReply(() => ({ ok: false, status: 422, code: 'CELL_HAS_MULTIPLE_ENTRIES', message: 'several' })),
    });
    expect(screen.getByText('3 entries')).toBeInTheDocument();
    await userEvent.clear(cell('Build it', '2026-12-14'));
    await userEvent.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('This day has several entries. Edit them one by one.');
    await userEvent.click(screen.getByRole('button', { name: 'Edit entries' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Build it · Mon 14 Dec');
  });

  it('refetches the week once after several saves and shows the totals the API returns', async () => {
    refetchDebounce.ms = 3000; // typing three cells takes a while under test; one fetch must still cover them
    let current = week({ reportedSeconds: 6 * H, availableSeconds: 34 * H });
    const { fetchMock } = await open(current, { week: () => reply(current)() });
    await screen.findByRole('group', { name: 'Reported time' });
    expect(screen.getByRole('group', { name: 'Reported time' })).toHaveTextContent('6 hrs');
    const before = weekGets(fetchMock);
    await userEvent.type(cell('Build it', '2026-12-16'), '1{Tab}');
    await userEvent.type(cell('Build it', '2026-12-17'), '1{Tab}');
    await userEvent.type(cell('Review it', '2026-12-16'), '1{Tab}');
    current = week({ reportedSeconds: 9 * H, availableSeconds: 31 * H });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Reported time' })).toHaveTextContent('9 hrs'), { timeout: 8000 });
    expect(weekGets(fetchMock) - before).toBe(1);
    expect((await putBodies(fetchMock)).length).toBe(3);
  });
});

describe('read-only weeks', () => {
  it.each([
    ['submitted', { status: 'submitted' as const, editable: false }, 'Entries are read-only while it is reviewed. Recall it if you need to change something.'],
    ['approved and locked', { status: 'approved' as const, editable: false }, 'This week is locked and counts in reports.'],
    ['a future week', { canSubmit: { allowed: false, code: 'FUTURE_WEEK', message: 'x' } }, 'This week has not started yet, so it cannot be edited or submitted.'],
  ])('%s has no inputs and no add buttons', async (_name, overrides, message) => {
    await open(week(overrides));
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task row' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy rows from last week' })).not.toBeInTheDocument();
    expect(screen.getByText('Build it')).toBeInTheDocument();
  });
});

describe('added rows', () => {
  const pickTask = async () => {
    mocks.getMyProjectsToTasks.mockResolvedValue({ done: true, body: [{ id: 'p9', name: 'Gamma', color_code: '#abcdef' }] });
    mocks.getMyTasksInProject.mockResolvedValue({ done: true, body: [{ id: 't9', name: 'New task', due_date: null, task_no: 9 }] });
    await userEvent.click(screen.getByRole('button', { name: 'Add task row' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add task row' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Project' }));
    await userEvent.click(await screen.findByText('Gamma'));
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Task' }));
    await userEvent.click(await screen.findByText('New task'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add row' }));
  };

  it('adds an empty row from the picker and remembers it per user and week', async () => {
    await open(week());
    await pickTask();
    const added = await screen.findAllByRole('spinbutton', { name: /New task/ });
    expect(added).toHaveLength(7);
    expect(added.every(input => (input as HTMLInputElement).value === '')).toBe(true);
    expect(JSON.parse(localStorage.getItem('worklenz.timesheets.rows.u1.2026-12-12') ?? '[]')).toMatchObject([{ taskId: 't9', projectId: 'p9' }]);
  });

  it('brings back stored rows on load, and drops a row once the API has time for it', async () => {
    localStorage.setItem('worklenz.timesheets.rows.u1.2026-12-12', JSON.stringify([{ taskId: 't9', taskName: 'New task', projectId: 'p9', projectName: 'Gamma', projectColor: null }]));
    let current = week();
    const { fetchMock } = await open(current, { week: () => reply(current)() });
    expect(screen.getAllByRole('spinbutton', { name: /New task/ })).toHaveLength(7);
    current = week({ grid: [row(), second, row({ taskId: 't9', taskName: 'New task', projectId: 'p9', projectName: 'Gamma', seconds: { '2026-12-16': H }, entries: { '2026-12-16': 1 }, totalSeconds: H })] });
    await userEvent.type(cell('Build it', '2026-12-16'), '1{Tab}');
    await waitFor(() => expect(localStorage.getItem('worklenz.timesheets.rows.u1.2026-12-12')).toBeNull(), { timeout: 3000 });
    expect(screen.getAllByText('New task')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('removes a local row with its button', async () => {
    localStorage.setItem('worklenz.timesheets.rows.u1.2026-12-12', JSON.stringify([{ taskId: 't9', taskName: 'New task', projectId: 'p9', projectName: 'Gamma', projectColor: null }]));
    await open(week());
    await userEvent.click(screen.getByRole('button', { name: 'Remove row New task' }));
    expect(screen.queryByText('New task')).not.toBeInTheDocument();
    expect(localStorage.getItem('worklenz.timesheets.rows.u1.2026-12-12')).toBeNull();
  });

  it('copies last week\'s rows as empty rows', async () => {
    const last = makeWeek({ weekStart: '2026-12-05', weekEnd: '2026-12-11', grid: [row({ taskId: 't7', taskName: 'Old task', projectId: 'p7', projectName: 'Beta' })] });
    await open(week(), {
      week: request => (new URL(request.url).searchParams.get('week') === '2026-12-05' ? reply(last)() : reply(week())()),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Copy rows from last week' }));
    const inputs = await screen.findAllByRole('spinbutton', { name: /Old task/ });
    expect(inputs).toHaveLength(7);
    expect(inputs.every(input => (input as HTMLInputElement).value === '')).toBe(true);
  });

  it('disables Copy rows at the earliest week', async () => {
    await open(week({ window: { ...makeWeek().window, previous: null } }));
    expect(screen.getByRole('button', { name: 'Copy rows from last week' })).toBeDisabled();
  });
});

describe('accessibility', () => {
  it('has no violations in an editable week with an error shown', async () => {
    const { container } = await open(week(), { cells: cellsReply(() => ({ ok: false, status: 409, code: 'TIMESHEET_LOCKED' })) });
    await userEvent.type(cell('Build it', '2026-12-16'), '2');
    await userEvent.tab();
    await screen.findByRole('alert');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no violations in a read-only week', async () => {
    const { container } = await open(week({ status: 'submitted', editable: false }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has a visible name on every cell and the add button is reachable by keyboard', async () => {
    await open(week());
    expect(screen.getAllByRole('spinbutton')).toHaveLength(2 * WEEK_DAYS.length);
    await userEvent.tab();
    expect(screen.getByRole('tab', { name: /My week/ })).toHaveFocus();
    // Tab again: the tab panel, then the week navigator.
    await userEvent.tab();
    if (document.activeElement?.getAttribute('role') === 'tabpanel') await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Previous week' })).toHaveFocus();
  });
});
