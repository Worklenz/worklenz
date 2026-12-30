import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';

vi.mock('@/api/api-client', () => ({ getCsrfToken: () => 'token', ensureCsrfToken: async () => 'token' }));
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
import globalButtonStyles from '@/styles/task-management.css?raw';
import { makeWeek, okCapabilities, renderTimesheets, stubTimesheetApi } from '@/features/timesheets/test-support';
import type { IMyTimesheetWeek, ITimesheetCapabilities } from '@/types/timesheets/timesheets.types';

const H = 3600;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = () => json(200, { done: true, body: {} });
const refused = (status: number, code: string) => () => json(status, { done: false, body: { code }, message: code });

const REJECTED: Partial<IMyTimesheetWeek> = {
  status: 'rejected',
  rejection: { reason: 'Move Thursday to the workshop', by: 'Nimal Perera', byId: 'u-n', at: '2026-12-14T10:05:00Z' },
  decision: { auto: false, by: 'Nimal Perera', byId: 'u-n', avatarUrl: null, at: '2026-12-14T10:05:00Z' },
};
const SUBMITTED: Partial<IMyTimesheetWeek> = {
  status: 'submitted',
  editable: false,
  version: 4,
  submittedAt: '2026-12-15T09:00:00Z',
  canSubmit: { allowed: false, code: 'INVALID_STATE', message: 'x' },
};

interface Options {
  capabilities?: Partial<ITimesheetCapabilities>;
  submit?: () => Response;
  recall?: () => Response;
}

/** Renders the page over a week that a test may replace (`server.week`) to stand for a server change. */
const open = async (overrides: Partial<IMyTimesheetWeek> = {}, options: Options = {}) => {
  const server = { week: makeWeek(overrides) };
  const fetchMock = stubTimesheetApi({
    capabilities: okCapabilities(options.capabilities),
    week: () => json(200, { done: true, body: server.week }),
    submit: options.submit ?? ok,
    recall: options.recall ?? ok,
  });
  const view = await renderTimesheets(<TimesheetsPage />);
  await screen.findByRole('table');
  const posts = () =>
    Promise.all(
      fetchMock.mock.calls
        .map(call => call[0] as Request)
        .filter(request => request.method === 'POST')
        .map(async request => ({ path: new URL(request.url).pathname, body: await request.clone().json() }))
    );
  return { server, posts, fetchMock, ...view };
};

const bar = () => screen.getByRole('region', { name: 'Timesheet submission' });
const submitButton = (name: 'Submit' | 'Resubmit' = 'Submit') => within(bar()).getByRole('button', { name });
const note = () => screen.getByRole('textbox');

// The reported case: strict submit on, 8 of 40 hrs. The server blocks it, so the button must be disabled.
// It looked enabled because a global dark-mode rule painted disabled primary buttons blue. jsdom does not
// cascade antd's `:where()` rules as browsers do, so this checks which global rules reach the button.
describe('a strict short week', () => {
  let styles: HTMLStyleElement;

  beforeEach(() => {
    styles = document.createElement('style');
    styles.textContent = globalButtonStyles;
    document.head.append(styles);
    document.documentElement.classList.add('dark');
  });
  afterEach(() => {
    styles.remove();
    document.documentElement.classList.remove('dark');
  });

  /** The global button rules that apply to an element, hovered or not. */
  const globalButtonRules = (element: Element) =>
    Array.from(styles.sheet?.cssRules ?? [])
      .map(rule => (rule as CSSStyleRule).selectorText ?? '')
      .filter(selector => /^\.dark \.ant-btn/.test(selector))
      .filter(selector => element.matches(selector.replace(/:hover$/, '')));

  const week = (reported: number, code: string | null) => ({
    requiredSeconds: 40 * H,
    reportedSeconds: reported * H,
    strictSubmit: true,
    canSubmit: { allowed: code === null, code, message: code },
  });

  it('shows the hours missing and keeps Submit disabled, with no global style painting over it', async () => {
    await open(week(8, 'STRICT_SUBMIT_SHORT'));
    expect(within(bar()).getByText('32 hrs missing')).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
    expect(globalButtonRules(submitButton())).toEqual([]);
  });

  it('leaves the global styles on an enabled Submit', async () => {
    await open(week(40, null));
    expect(submitButton()).toBeEnabled();
    expect(globalButtonRules(submitButton())).toHaveLength(4);
  });
});

describe('the Submit button follows canSubmit', () => {
  it.each([
    ['a short week', 30, null, false, '30 of 40 hrs · you can submit', null],
    ['an exact week', 40, null, false, null, null],
    ['over the limit', 44, 'OVER_REQUIRED', true, '4 hrs over 40 · remove them to submit', 'The week cannot be more than 40 hrs. Remove 4 hrs to submit.'],
    ['strict and short', 30, 'STRICT_SUBMIT_SHORT', true, '10 hrs missing', 'Log 10 more hrs to submit (available time must be 0).'],
    ['nothing logged', 0, 'NOTHING_LOGGED', true, 'Log some time first', 'Log some time before you submit.'],
    ['a running timer', 30, 'TIMER_RUNNING', true, 'A timer is running', 'Stop the running timer before you submit this week.'],
  ])('%s', async (_name, hours, code, disabled, hint, tooltip) => {
    await open({ reportedSeconds: hours * H, canSubmit: { allowed: code === null, code, message: code } });
    expect(submitButton().hasAttribute('disabled')).toBe(disabled);
    if (hint) expect(within(bar()).getByText(hint)).toBeInTheDocument();
    else expect(within(bar()).queryByText(/you can submit|to submit|missing/)).not.toBeInTheDocument();
    if (tooltip) {
      await userEvent.hover(submitButton().parentElement as HTMLElement);
      expect(await screen.findByRole('tooltip')).toHaveTextContent(tooltip);
    }
  });

  it.each([
    ['OVER_REQUIRED', 44, '4 hrs over 40 · remove them to submit', 'danger'],
    ['STRICT_SUBMIT_SHORT', 30, '10 hrs missing', 'danger'],
    ['NOTHING_LOGGED', 0, 'Log some time first', 'warning'],
    ['TIMER_RUNNING', 30, 'A timer is running', 'warning'],
  ])('colours the %s hint', async (code, hours, hint, tone) => {
    await open({ reportedSeconds: hours * H, canSubmit: { allowed: false, code, message: code } });
    expect(within(bar()).getByText(hint).closest('.ant-typography')).toHaveClass(`ant-typography-${tone}`);
  });

  it.each([
    ['open', {}, 'Open', 'Submit', false],
    ['submitted', SUBMITTED, 'Submitted', 'Submit', true],
    ['approved', { status: 'approved' as const, editable: false }, 'Approved', 'Submit', true],
    ['rejected', REJECTED, 'Rejected', 'Resubmit', false],
  ])('a %s week shows its status and button', async (_name, overrides, status, label, disabled) => {
    await open(overrides as Partial<IMyTimesheetWeek>);
    expect(screen.getByTestId('week-status')).toHaveTextContent(status);
    expect(submitButton(label as 'Submit').hasAttribute('disabled')).toBe(disabled);
  });

  it('shows the deadline and who approves', async () => {
    await open();
    expect(bar()).toHaveTextContent('Due Fri 18 Dec, 23:59 · Approver: Lee Lead');
  });
});

describe('submitting', () => {
  it('sends no note when it is left empty, with the version, and shows the new status', async () => {
    const view = await open({ reportedSeconds: 40 * H });
    await userEvent.click(submitButton());
    const dialog = await screen.findByRole('dialog', { name: 'Submit timesheet' });
    expect(within(dialog).queryByText(/hrs short/)).not.toBeInTheDocument();
    view.server.week = makeWeek(SUBMITTED);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(screen.getByTestId('week-status')).toHaveTextContent('Submitted'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await view.posts()).toEqual([{ path: '/api/v1/timesheets/my/2026-12-12/submit', body: { version: 1 } }]);
  });

  it('warns about a short week and sends the note', async () => {
    const view = await open();
    await userEvent.click(submitButton());
    const dialog = await screen.findByRole('dialog', { name: 'Submit timesheet' });
    expect(within(dialog).getByText('10 hrs short of 40 required')).toBeInTheDocument();
    await userEvent.type(note(), ' Public holiday ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    await waitFor(async () => expect((await view.posts())[0]?.body).toEqual({ note: 'Public holiday', version: 1 }));
  });

  it('titles a rejected week Resubmit and repeats the reason', async () => {
    await open(REJECTED);
    await userEvent.click(submitButton('Resubmit'));
    const dialog = await screen.findByRole('dialog', { name: 'Resubmit timesheet' });
    expect(within(dialog).getByText('Nimal Perera asked:')).toBeInTheDocument();
    expect(within(dialog).getByText('Move Thursday to the workshop')).toBeInTheDocument();
  });

  it('on STALE_VERSION reloads the week, says to try again and retries with the new version', async () => {
    let attempts = 0;
    const view = await open({}, { submit: () => (++attempts === 1 ? refused(409, 'STALE_VERSION')() : ok()) });
    await userEvent.click(submitButton());
    const dialog = await screen.findByRole('dialog', { name: 'Submit timesheet' });
    view.server.week = makeWeek({ version: 2, reportedSeconds: 32 * H });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    expect(await within(dialog).findByText(/latest version is loaded/)).toBeInTheDocument();
    expect(await within(dialog).findByText('8 hrs short of 40 required')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    await waitFor(async () => expect((await view.posts())[1]?.body).toEqual({ version: 2 }));
  });

  it.each([
    [422, 'OVER_REQUIRED', 'Reported time is above the required hours for this week.'],
    [422, 'TIMER_RUNNING', 'Stop the running timer before submitting this week.'],
    [409, 'INVALID_STATE', 'The status of this week has changed. The latest status is shown now.'],
    [500, 'SOMETHING', 'Something went wrong. Try again.'],
  ])('explains a %i %s refusal and stays open', async (status, code, message) => {
    await open({}, { submit: refused(status, code) });
    await userEvent.click(submitButton());
    const dialog = await screen.findByRole('dialog', { name: 'Submit timesheet' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
  });
});

describe('banners', () => {
  it('submitted: says who it waits for, and Recall reopens the week', async () => {
    const view = await open(SUBMITTED);
    expect(screen.getByText(/Submitted .*15 Dec.* · waiting for Lee Lead/)).toBeInTheDocument();
    view.server.week = makeWeek({ version: 5 });
    await userEvent.click(screen.getByRole('button', { name: 'Recall' }));
    await waitFor(() => expect(screen.getByTestId('week-status')).toHaveTextContent('Open'));
    expect(screen.queryByRole('button', { name: 'Recall' })).not.toBeInTheDocument();
    expect(await view.posts()).toEqual([{ path: '/api/v1/timesheets/my/2026-12-12/recall', body: { version: 4 } }]);
  });

  it('keeps the refusal visible when a recall comes after the decision', async () => {
    const view = await open(SUBMITTED, { recall: refused(409, 'INVALID_STATE') });
    view.server.week = makeWeek({ status: 'approved', editable: false });
    await userEvent.click(screen.getByRole('button', { name: 'Recall' }));
    expect(await screen.findByText(/status of this week has changed/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('week-status')).toHaveTextContent('Approved'));
  });

  it('approved: by whom and when, locked', async () => {
    await open({
      status: 'approved',
      editable: false,
      decision: { auto: false, by: 'Nimal Perera', byId: 'u-n', avatarUrl: null, at: '2026-12-15T09:00:00Z' },
    });
    expect(screen.getByText(/Approved by Nimal Perera · .*15 Dec/)).toBeInTheDocument();
    expect(screen.getByText('This week is locked and counts in reports.')).toBeInTheDocument();
  });

  it('auto-approved: names nobody', async () => {
    await open({
      status: 'approved',
      editable: false,
      approvers: [],
      decision: { auto: true, by: null, byId: null, avatarUrl: null, at: '2026-12-15T09:00:00Z' },
    });
    expect(screen.getByText(/Approved automatically · .*15 Dec/)).toBeInTheDocument();
    expect(screen.getByText(/Nobody else can approve your week\./)).toBeInTheDocument();
  });

  it('rejected: approver, reason, two steps, and Fix entries moves to the unlocked grid', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await open({
      ...REJECTED,
      grid: [
        {
          taskId: 't1', taskName: 'Build it', billable: false, projectId: 'p1', projectName: 'Alpha', projectColor: null,
          teamId: 'team1', teamName: null, seconds: {}, entries: {}, logs: [], totalSeconds: 0,
        },
      ],
    });
    const card = screen.getByRole('region', { name: 'Your timesheet for Sat 12 Dec – Fri 18 Dec 2026 was sent back' });
    expect(card).toHaveTextContent('Nimal Perera');
    expect(card).toHaveTextContent('Move Thursday to the workshop');
    expect(within(card).getAllByRole('listitem')).toHaveLength(2);
    await userEvent.click(within(card).getByRole('button', { name: 'Fix entries' }));
    expect(scroll).toHaveBeenCalled();
    expect(screen.getAllByRole('spinbutton')[0]).toHaveFocus();
  });

  it('upcoming week: no Submit button', async () => {
    await open({ canSubmit: { allowed: false, code: 'FUTURE_WEEK', message: 'x' } });
    expect(screen.getByText('Upcoming week')).toBeInTheDocument();
    expect(within(bar()).queryByRole('button', { name: 'Submit' })).not.toBeInTheDocument();
  });

  it('overdue: the deadline and the back window', async () => {
    await open({ overdue: true });
    expect(screen.getByText('Not submitted · the deadline was Fri 18 Dec, 23:59')).toBeInTheDocument();
    expect(screen.getByText('You can still submit this week while it is within the last 1 week.')).toBeInTheDocument();
  });

  it('an open week inside its deadline has no banner', async () => {
    await open();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a week from before approvals: says so and offers no submit', async () => {
    await open({ status: 'approved', editable: false, preApprovals: true, version: null });
    expect(screen.getByText(/before approvals were turned on/)).toBeInTheDocument();
    expect(screen.getByText('Edit these through Log time as before.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Timesheet submission' })).not.toBeInTheDocument();
  });

  it('a week from before the person joined: says so and offers no submit', async () => {
    await open({ status: 'approved', editable: false, beforeJoining: true, version: null });
    expect(screen.getByText(/ended before you joined/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Timesheet submission' })).not.toBeInTheDocument();
  });
});

describe('rejected weeks and history', () => {
  const rejectedWeeks = [
    { weekStart: '2026-12-12', weekEnd: '2026-12-18', by: 'Lee Lead' },
    { weekStart: '2026-12-05', weekEnd: '2026-12-11', by: 'Nimal Perera' },
  ];

  it('counts every rejected week on the tab and lists the others in the strip', async () => {
    await open({ rejectedWeeks });
    expect(screen.getByRole('tab')).toHaveTextContent('2 rejected weeks');
    expect(screen.getByText('1 rejected week needs your attention')).toBeInTheDocument();
    expect(screen.getByText('Sat 5 Dec – Fri 11 Dec 2026 · rejected by Nimal Perera')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open 5 Dec' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('week=2026-12-05'));
  });

  it('shows no count or strip without rejected weeks', async () => {
    await open();
    expect(screen.getByRole('tab')).toHaveTextContent(/^My week$/);
    expect(screen.queryByText(/need(s)? your attention/)).not.toBeInTheDocument();
  });

  it('lists events newest first with their comments', async () => {
    await open({
      events: [
        { id: 'e1', action: 'submitted', actorId: 'u1', actorName: 'Mia', comment: 'done', at: '2026-12-11T17:40:00Z' },
        { id: 'e2', action: 'rejected', actorId: 'u-n', actorName: 'Nimal', comment: 'Split Friday', at: '2026-12-14T10:05:00Z' },
      ],
    });
    const items = within(screen.getByRole('list', { name: 'History' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Rejected by Nimal');
    expect(items[0]).toHaveTextContent('Split Friday');
    expect(items[1]).toHaveTextContent('Submitted by Mia');
  });
});

describe('a plan without approvals', () => {
  it('hides submit, banners, strip, count and history, and leaves the grid as it was', async () => {
    await open(
      {
        ...SUBMITTED,
        rejectedWeeks: [{ weekStart: '2026-12-05', weekEnd: '2026-12-11', by: null }],
        events: [{ id: 'e1', action: 'submitted', actorId: 'u1', actorName: 'Mia', comment: null, at: '2026-12-11T17:40:00Z' }],
      },
      { capabilities: { approvalsLocked: true } }
    );
    expect(screen.queryByRole('region', { name: 'Timesheet submission' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Recall' })).not.toBeInTheDocument();
    expect(screen.queryByText(/need(s)? your attention/)).not.toBeInTheDocument();
    expect(screen.queryByText('History')).not.toBeInTheDocument();
    expect(screen.getByRole('tab')).toHaveTextContent(/^My week$/);
    expect(screen.getByText('This week is submitted. Recall it to make changes.')).toBeInTheDocument();
  });
});

describe('accessibility', () => {
  it('has no violations in a rejected week with a strip, history and the modal', async () => {
    const { baseElement } = await open({
      ...REJECTED,
      rejectedWeeks: [{ weekStart: '2026-12-05', weekEnd: '2026-12-11', by: 'Lee Lead' }],
      events: [{ id: 'e1', action: 'rejected', actorId: 'u-n', actorName: 'Nimal', comment: 'x', at: '2026-12-14T10:05:00Z' }],
    });
    await userEvent.click(submitButton('Resubmit'));
    await screen.findByRole('dialog');
    expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations();
  });

  it('has no violations in a submitted week and with a disabled button', async () => {
    const submitted = await open(SUBMITTED);
    expect(await axe(submitted.container)).toHaveNoViolations();
  });
});
