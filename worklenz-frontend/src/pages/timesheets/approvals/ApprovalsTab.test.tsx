import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';

vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  ensureCsrfToken: async () => 'token',
}));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => ({ id: 'u1' }) }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

vi.setConfig({ testTimeout: 30000 });

import { TimesheetsPage } from '../TimesheetsPage';
import { TimesheetGuard } from '@/guards/TimesheetGuard';
import {
  failing,
  makeDetail,
  makeQueue,
  makeRow,
  okCapabilities,
  okWeek,
  renderTimesheets,
  stubTimesheetApi,
} from '@/features/timesheets/test-support';
import type {
  IApprovalDetail,
  IApprovalRow,
  ITimesheetCapabilities,
} from '@/types/timesheets/timesheets.types';

const H = 3600;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (body: unknown = {}) => json(200, { done: true, body });
const refused = (status: number, code: string, extra: object = {}) =>
  json(status, { done: false, body: { code, ...extra }, message: code });

const person = (id: string, name: string) => ({ id, name, avatarUrl: null });
const MIA = makeRow();
const SAM = makeRow({
  member: person('u-sam', 'Sam Member'),
  timesheetId: 'ts-sam',
  reportedSeconds: 8 * H,
  availableSeconds: 32 * H,
  short: true,
});
const OLA = makeRow({
  member: person('u-ola', 'Ola Open'),
  timesheetId: null,
  status: 'open',
  version: null,
  submittedAt: null,
  reportedSeconds: 0,
  availableSeconds: 40 * H,
});
const APA = makeRow({
  member: person('u-apa', 'Apa Approved'),
  timesheetId: 'ts-apa',
  status: 'approved',
  version: 3,
  decision: {
    auto: false,
    by: 'Lee Lead',
    byId: 'u-l',
    avatarUrl: null,
    at: '2026-12-15T11:00:00Z',
  },
});

interface Posted {
  path: string;
  body: Record<string, unknown>;
}

interface Options {
  rows?: IApprovalRow[];
  capabilities?: Partial<ITimesheetCapabilities>;
  detail?: Partial<IApprovalDetail>;
  teams?: { id: string; name: string }[];
  pending?: number;
  route?: string;
  /** Answers a POST; by default it succeeds. */
  post?: (posted: Posted) => Response;
  queue?: () => Response;
  /** The control that shows the queue has loaded, and whose week the drawer opens. */
  ready?: string;
  member?: string;
}

const open = async (options: Options = {}) => {
  const posts: Posted[] = [];
  const gets: string[] = [];
  stubTimesheetApi({
    capabilities: okCapabilities({ isApprover: true, ...options.capabilities }),
    week: okWeek(),
    approvals: async request => {
      const url = new URL(request.url);
      const path = url.pathname.split('/approvals')[1] ?? '';
      if (request.method === 'POST') {
        const posted = { path, body: await request.clone().json() };
        posts.push(posted);
        if (options.post) return options.post(posted);
        if (path === '/bulk-approve') {
          return ok({
            results: (posted.body.items as { id: string }[]).map(item => ({
              id: item.id,
              ok: true,
            })),
          });
        }
        if (path === '/remind') {
          return ok({
            results: (posted.body.userIds as string[]).map(userId => ({ userId, ok: true })),
          });
        }
        return ok();
      }
      gets.push(path + url.search);
      if (path === '/pending-count') return ok({ count: options.pending ?? 2 });
      if (path.startsWith('/ts-')) return ok(makeDetail(options.detail));
      if (options.queue) return options.queue();
      return ok(
        makeQueue(options.rows ?? [MIA, SAM, OLA, APA], {
          weekStart: url.searchParams.get('week') ?? '2026-12-12',
          ...(options.teams && { teams: options.teams }),
        })
      );
    },
  });
  const view = await renderTimesheets(<TimesheetsPage />, {
    route: options.route ?? '/worklenz/home/my-timesheet?tab=approvals',
  });
  return { posts, gets, ...view };
};

const ready = () => screen.findByRole('button', { name: 'Approve Mia Member' });
const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
const dialog = () => screen.findByRole('dialog');

describe('who sees the Approvals tab', () => {
  it('only approvers, with a red count of the weeks waiting', async () => {
    await open({ pending: 3, route: '/worklenz/home/my-timesheet' });
    const tab = await screen.findByRole('tab', { name: /Approvals/ });
    await waitFor(() => expect(tab).toHaveTextContent('3 timesheets waiting'));
    cleanup();
    await open({ capabilities: { isApprover: false } });
    await screen.findByRole('tab', { name: 'My week' });
    expect(screen.queryByRole('tab', { name: /Approvals/ })).not.toBeInTheDocument();
  });

  it('is hidden when the plan locks approvals', async () => {
    const { gets } = await open({ capabilities: { approvalsLocked: true } });
    await screen.findByRole('tab', { name: 'My week' });
    expect(screen.queryByRole('tab', { name: /Approvals/ })).not.toBeInTheDocument();
    expect(gets).toEqual([]);
  });

  it('an approver without a timesheet lands on Approvals and has no My week tab', async () => {
    await open({ capabilities: { hasTimesheet: false }, route: '/worklenz/home/my-timesheet' });
    await ready();
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.queryByRole('tab', { name: 'My week' })).not.toBeInTheDocument();
  });

  it.each([
    ['an approver without a timesheet', { isApprover: true }, true],
    ['the same with approvals locked', { isApprover: true, approvalsLocked: true }, false],
    ['neither', { isApprover: false }, false],
  ])('the page guard: %s', async (_name, capabilities, shown) => {
    stubTimesheetApi({ capabilities: okCapabilities({ hasTimesheet: false, ...capabilities }) });
    await renderTimesheets(
      <TimesheetGuard>
        <div>the page</div>
      </TimesheetGuard>
    );
    expect(await screen.findByText(shown ? 'the page' : 'elsewhere')).toBeInTheDocument();
  });
});

describe('the queue', () => {
  it('shows the summary, chips with counts, short weeks, decisions and due dates', async () => {
    await open();
    await ready();
    expect(screen.getByText('3 of 4 submitted')).toBeInTheDocument();
    expect(screen.getByText(/2 waiting/)).toBeInTheDocument();
    const chips = within(screen.getByRole('group', { name: 'Filter by status' }));
    expect(chips.getAllByRole('button').map(button => button.textContent)).toEqual([
      'All 4',
      'Submitted 2',
      'Not submitted 1',
      'Approved 1',
      'Rejected 0',
    ]);
    expect(rowOf('Sam Member')).toHaveTextContent('Submitted short');
    expect(rowOf('Mia Member')).not.toHaveTextContent('Submitted short');
    expect(rowOf('Apa Approved')).toHaveTextContent('Lee Lead');
    expect(rowOf('Ola Open')).toHaveTextContent('Due Fri 18 Dec, 23:59');
    // A week with no row has nothing to open.
    expect(
      within(rowOf('Ola Open')).queryByRole('button', { name: /Ola Open$/ })
    ).toHaveAccessibleName('Remind Ola Open');
  });

  it('says overdue after the deadline and Reminded today once reminded', async () => {
    await open({ rows: [MIA, { ...OLA, overdue: true, remindedToday: true }] });
    await ready();
    expect(rowOf('Ola Open')).toHaveTextContent('Overdue');
    expect(screen.getByRole('button', { name: 'Reminded today: Ola Open' })).toBeDisabled();
  });

  it('filters by chip, and offers a team filter only with more than one team', async () => {
    const { gets } = await open({
      teams: [
        { id: 't-a', name: 'Team A' },
        { id: 't-b', name: 'Team B' },
      ],
    });
    await ready();
    await click('Not submitted 1');
    expect(screen.queryByText('Mia Member')).not.toBeInTheDocument();
    expect(screen.getByText('Ola Open')).toBeInTheDocument();
    await click('Rejected 0');
    expect(screen.getByText('Nothing here for this filter.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Team' }));
    await userEvent.click(await screen.findByTitle('Team B'));
    await waitFor(() => expect(gets.some(path => path.includes('teamId=t-b'))).toBe(true));
    cleanup();
    await open();
    await ready();
    expect(screen.queryByRole('combobox', { name: 'Team' })).not.toBeInTheDocument();
  });

  it('moves through the back window only', async () => {
    const { gets } = await open();
    await ready();
    expect(screen.getByRole('button', { name: 'Next week' })).toBeDisabled();
    await click('Previous week');
    await waitFor(() => expect(gets.some(path => path.includes('week=2026-12-05'))).toBe(true));
    expect(screen.getByTestId('location')).toHaveTextContent('week=2026-12-05');
  });

  it('has loading, empty and error states', async () => {
    await open({ rows: [] });
    expect(await screen.findByText('No timesheets to review for this week.')).toBeInTheDocument();
    cleanup();
    let healthy = false;
    await open({
      queue: () =>
        healthy ? ok(makeQueue([MIA])) : (failing(new Request('http://x')) as Response),
    });
    expect(await screen.findByText('Could not load approvals')).toBeInTheDocument();
    healthy = true;
    await click('Try again');
    expect(await ready()).toBeInTheDocument();
  });
});

describe('actions', () => {
  it('approve sends the version and totals on screen, then reloads the queue', async () => {
    const { posts, gets } = await open();
    await userEvent.click(await ready());
    expect(await screen.findByText("Approved Mia Member's week.")).toBeInTheDocument();
    expect(posts).toEqual([
      {
        path: '/ts-mia/approve',
        body: { version: 2, requiredSeconds: 40 * H, reportedSeconds: 40 * H },
      },
    ]);
    await waitFor(() => expect(gets.filter(path => path === '').length).toBeGreaterThan(1));
  });

  it('reject needs a reason', async () => {
    const { posts } = await open();
    await ready();
    await click('Reject Mia Member');
    const modal = within(await dialog());
    expect(modal.getByRole('button', { name: 'Reject' })).toBeDisabled();
    await userEvent.type(
      modal.getByRole('textbox', { name: 'Reason (required)' }),
      '  Add Friday '
    );
    await userEvent.click(modal.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText("Rejected Mia Member's week.")).toBeInTheDocument();
    expect(posts).toEqual([{ path: '/ts-mia/reject', body: { version: 2, reason: 'Add Friday' } }]);
  });

  it('remind, one or selected', async () => {
    const { posts } = await open();
    await ready();
    await click('Remind Ola Open');
    expect(await screen.findByText('Reminders sent: 1.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Ola Open' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Mia Member' }));
    await click('Remind selected (1)');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({ path: '/remind', body: { week: '2026-12-12', userIds: ['u-ola'] } });
  });

  it('a reminder already sent is reported', async () => {
    await open({
      post: () => ok({ results: [{ userId: 'u-ola', ok: false, code: 'ALREADY_SENT' }] }),
    });
    await ready();
    await click('Remind Ola Open');
    expect(await screen.findByText(/A reminder was already sent today/)).toBeInTheDocument();
  });

  it('bulk approve: one confirm for the short weeks, then only those are resent with confirmShort', async () => {
    const { posts } = await open({
      post: posted => {
        if (posted.path !== '/bulk-approve') return ok();
        const items = posted.body.items as { id: string }[];
        return ok({
          results: items.map(item =>
            item.id === 'ts-sam' && !posted.body.confirmShort
              ? {
                  id: item.id,
                  ok: false,
                  statusCode: 422,
                  code: 'SHORT_NEEDS_CONFIRM',
                  missingSeconds: 32 * H,
                }
              : { id: item.id, ok: true }
          ),
        });
      },
    });
    await ready();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Mia Member' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Sam Member' }));
    await click('Approve selected (2)');
    const modal = await dialog();
    expect(modal).toHaveTextContent('Sam Member: 32 hrs missing');
    expect(modal).not.toHaveTextContent('Mia Member');
    await userEvent.click(within(modal).getByRole('button', { name: 'Approve anyway' }));
    expect(await screen.findByText("Approved Sam Member's week.")).toBeInTheDocument();
    const totals = { version: 2, requiredSeconds: 40 * H };
    expect(posts).toEqual([
      {
        path: '/bulk-approve',
        body: {
          items: [
            { id: 'ts-mia', ...totals, reportedSeconds: 40 * H },
            { id: 'ts-sam', ...totals, reportedSeconds: 8 * H },
          ],
        },
      },
      { path: '/ts-sam/approve', body: { ...totals, reportedSeconds: 8 * H, confirmShort: true } },
    ]);
  });

  it('a single short approve asks first and can be cancelled', async () => {
    const { posts } = await open({
      post: () => refused(422, 'SHORT_NEEDS_CONFIRM', { missingSeconds: 32 * H }),
    });
    await ready();
    await click('Approve Sam Member');
    const modal = within(await dialog());
    await userEvent.click(modal.getByRole('button', { name: 'Cancel' }));
    expect(posts).toHaveLength(1);
  });

  it.each([
    [
      'ALREADY_DECIDED',
      { status: 'approved', decidedBy: 'Lou Lead', decidedAt: '2026-12-15T11:00:00' },
      'Already approved by Lou Lead · Tue 15 Dec, 11:00.',
    ],
    [
      'ALREADY_DECIDED',
      { status: 'rejected', decidedBy: 'Lou Lead', decidedAt: '2026-12-15T11:00:00' },
      'Already rejected by Lou Lead · Tue 15 Dec, 11:00.',
    ],
    ['ALREADY_DECIDED', { status: 'approved', auto: true }, 'Already approved.'],
    ['STALE_VERSION', {}, 'This week changed while you had it open.'],
    ['TOTALS_CHANGED', {}, 'The hours changed.'],
    ['INVALID_STATE', {}, 'The status of this week has changed.'],
    ['NOT_APPROVER', {}, "You can no longer approve this person's timesheet."],
  ])('a refused approve (%s) says why and reloads', async (code, extra, text) => {
    const { gets } = await open({ post: () => refused(409, code, extra) });
    await userEvent.click(await ready());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Mia Member');
    expect(alert).toHaveTextContent(text);
    await waitFor(() => expect(gets.filter(path => path === '').length).toBeGreaterThan(1));
  });

  it('a refused bulk item is named beside the ones that went through', async () => {
    await open({
      post: () =>
        ok({
          results: [
            { id: 'ts-mia', ok: true },
            {
              id: 'ts-sam',
              ok: false,
              statusCode: 409,
              code: 'ALREADY_DECIDED',
              status: 'approved',
              decidedBy: 'Lou Lead',
              decidedAt: null,
            },
          ],
        }),
    });
    await ready();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Mia Member' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Sam Member' }));
    await click('Approve selected (2)');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Approved: 1.');
    expect(alert).toHaveTextContent('Sam Member: Already approved by Lou Lead');
  });
});

const DETAIL: Partial<IApprovalDetail> = {
  submitNote: 'Friday was a half day',
  previousRejection: { reason: 'Add Thursday', by: 'Lee Lead', at: '2026-12-14T10:00:00Z' },
  short: true,
  reportedSeconds: 8 * H,
  availableSeconds: 32 * H,
  loggedSeconds: 8 * H,
  events: [
    {
      id: 'e1',
      action: 'submitted',
      actorId: 'u-mia',
      actorName: 'Mia Member',
      comment: null,
      at: '2026-12-15T09:00:00Z',
    },
  ],
  days: makeDetail().days.map((day, index) => ({ ...day, loggedSeconds: index === 2 ? 8 * H : 0 })),
  grid: [
    {
      taskId: 'k1',
      taskName: 'Build it',
      billable: true,
      projectId: 'p1',
      projectName: 'Proj',
      projectColor: null,
      teamId: 't-a',
      teamName: null,
      seconds: { '2026-12-14': 8 * H },
      entries: { '2026-12-14': 1 },
      totalSeconds: 8 * H,
      logs: [
        {
          id: 'l1',
          date: '2026-12-14',
          start: '2026-12-14T09:00:00+00:00',
          end: '2026-12-14T17:00:00+00:00',
          seconds: 8 * H,
          description: 'Wrote the parser',
        },
      ],
    },
  ],
};

const openDrawer = async (options: Options = {}) => {
  const view = await open({ detail: DETAIL, ...options });
  if (options.ready) {
    await screen.findByRole(options.ready.startsWith('Select') ? 'checkbox' : 'button', { name: options.ready });
  } else await ready();
  await click(new RegExp(`^(\\w )?${options.member ?? 'Mia Member'}$`));
  const drawer = await dialog();
  await within(drawer).findByRole('table');
  return { ...view, drawer: within(drawer), element: drawer };
};

describe('the review drawer', () => {
  it('shows the grid with Leave and Available, the note, banners, approvers and history', async () => {
    const { drawer, element } = await openDrawer();
    expect(element).toHaveTextContent('Submitted 32 hrs short of 40');
    expect(element).toHaveTextContent('Resubmitted after a rejection');
    expect(element).toHaveTextContent('Lee Lead had asked: “Add Thursday”');
    expect(element).toHaveTextContent('Note from Mia Member');
    expect(element).toHaveTextContent('Friday was a half day');
    expect(drawer.getByText('Leave')).toBeInTheDocument();
    const available = drawer.getByText('Available').closest('tr') as HTMLElement;
    // Nothing missing on Monday (8 logged); 8 on each other working day; the week's 32 last.
    expect(within(available).getByRole('rowheader')).toHaveTextContent('Available');
    expect(
      within(available)
        .getAllByRole('cell')
        .map(cell => cell.textContent)
    ).toEqual(['–', '–', '–', '8h', '8h', '8h', '8h', '32h']);
    // The same header and total styles as My Timesheet, so approvers read the same table.
    const table = drawer.getByRole('table');
    expect(table).toHaveClass('week-grid-table');
    const totals = Array.from(table.querySelectorAll('tfoot td'));
    expect(totals.map(total => total.textContent).at(2)).toBe('8h / 8h');
    expect(totals.at(-1)?.querySelector('.week-grid-percent')).toHaveClass('is-under');
    expect(drawer.getByText('Approvers')).toBeInTheDocument();
    expect(drawer.getByText('History')).toBeInTheDocument();
    expect(drawer.queryByRole('spinbutton')).not.toBeInTheDocument();
    await userEvent.click(
      drawer.getByRole('button', { name: 'Build it, Mon 14 Dec: 8 hrs, show entries' })
    );
    expect(await screen.findByText('Wrote the parser')).toBeInTheDocument();
  });

  it('takes leave off the days when it is not counted, and notes full leave days only', async () => {
    const onLeave: Record<string, number> = { '2026-12-15': 8 * H, '2026-12-16': 4 * H };
    const { drawer, element } = await openDrawer({
      detail: {
        ...DETAIL,
        countTimeOff: false,
        requiredSeconds: 28 * H,
        reportedSeconds: 8 * H,
        availableSeconds: 20 * H,
        days: (DETAIL.days ?? []).map(day => ({ ...day, leaveSeconds: onLeave[day.date] ?? 0 })),
        leave: { approved: Object.entries(onLeave).map(([date, seconds]) => ({ date, seconds })), pending: [] },
      },
    });
    const cells = (name: string) =>
      within(drawer.getByText(name).closest('tr') as HTMLElement)
        .getAllByRole('cell')
        .map(cell => cell.textContent);
    // Sat, Sun off; Mon 8 logged; Tue full leave; Wed 4 h leave; Thu and Fri share what is left.
    expect(cells('Available')).toEqual(['–', '–', '–', '–', '4h', '8h', '8h', '20h']);
    expect(cells('Leave').at(-1)).toBe('12h');
    expect(element).toHaveTextContent('Total logged');
    expect(element).not.toHaveTextContent('Total (incl. leave)');
    const note = 'On approved leave this day';
    expect(drawer.getByRole('columnheader', { name: /Tue 15/ })).toHaveTextContent(note);
    expect(drawer.getByRole('columnheader', { name: /Wed 16/ })).not.toHaveTextContent(note);
    expect(element.querySelectorAll(`tbody td[title="${note}"]`)).toHaveLength(1);
  });

  it('approves with the totals the drawer shows, and shows a conflict inside the drawer', async () => {
    const { drawer, posts } = await openDrawer({
      post: () =>
        refused(409, 'ALREADY_DECIDED', {
          status: 'approved',
          decidedBy: 'Lou Lead',
          decidedAt: null,
        }),
    });
    await userEvent.click(drawer.getByRole('button', { name: 'Approve timesheet' }));
    // The drawer is in front, so the notice shows there and not behind it.
    await waitFor(() =>
      expect(screen.getByRole('dialog')).toHaveTextContent('Already approved by Lou Lead')
    );
    expect(screen.getAllByText(/Already approved by Lou Lead/)).toHaveLength(1);
    expect(posts).toEqual([
      {
        path: '/ts-mia/approve',
        body: { version: 2, requiredSeconds: 40 * H, reportedSeconds: 8 * H },
      },
    ]);
  });

  it('an approved week offers Reopen and Reject, each with a reason', async () => {
    const approved: Partial<IApprovalDetail> = {
      status: 'approved',
      version: 3,
      decision: APA.decision,
    };
    const { drawer, element, posts } = await openDrawer({ detail: approved });
    expect(element).toHaveTextContent('Approved by Lee Lead');
    expect(drawer.queryByRole('button', { name: 'Approve timesheet' })).not.toBeInTheDocument();
    expect(drawer.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    await userEvent.click(drawer.getByRole('button', { name: 'Reopen' }));
    const box = await screen.findByRole('textbox', { name: 'Reason (required)' });
    await userEvent.type(box, 'Wrong project');
    await userEvent.click(
      within(box.closest('[role="dialog"]') as HTMLElement).getByRole('button', { name: 'Reopen' })
    );
    await waitFor(() =>
      expect(posts).toEqual([
        { path: '/ts-mia/reopen', body: { version: 3, reason: 'Wrong project' } },
      ])
    );
  });

  it.each([
    ['REJECT_WINDOW_CLOSED', 'This approved week is too old to reject.'],
    ['REOPEN_WINDOW_CLOSED', 'This week is too old to reopen.'],
  ])('%s is explained', async (code, text) => {
    const action = code.startsWith('REJECT') ? 'Reject' : 'Reopen';
    const { drawer } = await openDrawer({
      detail: { status: 'approved', decision: APA.decision },
      post: () => refused(403, code),
    });
    await userEvent.click(drawer.getByRole('button', { name: action }));
    const box = await screen.findByRole('textbox', { name: 'Reason (required)' });
    await userEvent.type(box, 'x');
    await userEvent.click(
      within(box.closest('[role="dialog"]') as HTMLElement).getByRole('button', { name: action })
    );
    await waitFor(() => expect(document.body).toHaveTextContent(text));
  });
});

describe('the drawer reminder', () => {
  const REJECTED_ROW = makeRow({ status: 'rejected', version: 3 });

  it.each(['open', 'rejected'] as const)('sends one for a %s week, then says Reminded today', async status => {
    let sent = false;
    const { drawer, posts } = await openDrawer({
      detail: { status },
      queue: () => ok(makeQueue([{ ...REJECTED_ROW, status, remindedToday: sent }])),
      post: () => {
        sent = true;
        return ok({ results: [{ userId: 'u-mia', ok: true }] });
      },
      ready: 'Remind Mia Member',
    });
    await userEvent.click(drawer.getByRole('button', { name: 'Send reminder' }));
    await waitFor(() => expect(drawer.getByRole('button', { name: 'Reminded today' })).toBeDisabled());
    expect(posts).toEqual([{ path: '/remind', body: { week: '2026-12-12', userIds: ['u-mia'] } }]);
  });

  it('is not offered for a week the member cannot open', async () => {
    const { drawer } = await openDrawer({
      detail: { status: 'open' },
      rows: [{ ...REJECTED_ROW, status: 'open', remindable: false }, APA],
      ready: 'Select Mia Member',
    });
    expect(drawer.queryByRole('button', { name: /remind/i })).not.toBeInTheDocument();
  });
});

describe('weeks older than the back window (Owners and Admins)', () => {
  const window = { earliest: '2025-12-13', latest: '2026-12-12', backEarliest: '2026-11-21' };
  const old = (weekStart: string) => () => ok(makeQueue([APA], { weekStart, window }));

  it('can be stepped back to, up to the earliest the server gives', async () => {
    await open({ queue: old('2026-11-21') });
    expect(await screen.findByRole('button', { name: 'Previous week' })).toBeEnabled();
    cleanup();
    await open({ queue: old('2025-12-13') });
    expect(await screen.findByRole('button', { name: 'Previous week' })).toBeDisabled();
  });

  it('a Team Lead stops at the back window', async () => {
    await open({ queue: () => ok(makeQueue([APA], { weekStart: '2026-11-21' })) });
    expect(await screen.findByRole('button', { name: 'Previous week' })).toBeDisabled();
  });

  it('an old approved week offers Reopen but not Reject', async () => {
    const { drawer } = await openDrawer({
      detail: { status: 'approved', decision: APA.decision },
      queue: old('2026-11-14'),
      ready: 'Select Apa Approved',
      member: 'Apa Approved',
    });
    expect(screen.queryByRole('button', { name: 'Reject Apa Approved' })).not.toBeInTheDocument();
    expect(drawer.getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(drawer.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });
});

describe('accessibility', () => {
  it('the queue has no violations', async () => {
    const { container } = await open();
    await ready();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('the open drawer has no violations', async () => {
    await openDrawer();
    expect(
      await axe(document.body, { rules: { region: { enabled: false } } })
    ).toHaveNoViolations();
  });

  it('the error state has no violations', async () => {
    const { container } = await open({ queue: () => failing(new Request('http://x')) as Response });
    await screen.findByText('Could not load approvals');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('a link from a notification', () => {
  const link = (week: string, id: string) =>
    `/worklenz/home/my-timesheet?tab=approvals&week=${week}&open=${id}`;

  it('?open= opens that week with the review drawer, and closing it drops the parameter', async () => {
    const { gets } = await open({ route: link('2026-12-05', 'ts-mia') });
    const drawer = await dialog();
    await waitFor(() => expect(drawer).toHaveTextContent('Mia Member'));
    expect(gets).toContain('?week=2026-12-05');
    expect(gets).toContain('/ts-mia');
    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('?tab=approvals&week=2026-12-05')
    );
    expect(screen.getByTestId('location')).not.toHaveTextContent('open=');
  });

  it('opens the drawer even when the queue does not reach that week', async () => {
    await open({
      route: link('2026-09-05', 'ts-mia'),
      queue: () => refused(400, 'WEEK_OUT_OF_RANGE'),
    });
    expect(await screen.findByText('Could not load approvals')).toBeInTheDocument();
    const drawer = await dialog();
    await waitFor(() => expect(drawer).toHaveTextContent('Mia Member'));
  });
});
