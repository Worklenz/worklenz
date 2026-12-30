import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';

vi.mock('@/api/api-client', () => ({ getCsrfToken: () => 'token', ensureCsrfToken: async () => 'token' }));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
const session = vi.hoisted(() => ({ ownerOrAdmin: false }));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => null, isOwnerOrAdmin: () => session.ownerOrAdmin }) }));
vi.mock('@/hooks/useMixpanelTracking', () => ({ useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  session.ownerOrAdmin = false;
});

import { TimesheetsPage } from './TimesheetsPage';
import { failing, okCapabilities, okWeek, makeWeek, renderTimesheets, stubTimesheetApi } from '@/features/timesheets/test-support';

const open = (route = '/worklenz/home/my-timesheet') => renderTimesheets(<TimesheetsPage />, { route });

vi.setConfig({ testTimeout: 30000 });

describe('TimesheetsPage', () => {
  it('shows the week label and the three cards in hours', async () => {
    stubTimesheetApi({
      capabilities: okCapabilities(),
      week: okWeek({ loggedSeconds: 28 * 3600, leaveSeconds: 2.5 * 3600, reportedSeconds: 30.5 * 3600, availableSeconds: 9.5 * 3600 }),
    });
    await open();
    expect(await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Required time' })).toHaveTextContent('40 hrs');
    expect(screen.getByRole('group', { name: 'Reported time' })).toHaveTextContent('30.5 hrs');
    expect(screen.getByRole('group', { name: 'Reported time' })).toHaveTextContent('28 worked + 2.5 leave');
    expect(screen.getByRole('group', { name: 'Available time' })).toHaveTextContent('9.5 hrs');
    expect(screen.getByRole('group', { name: 'Available time' })).toHaveTextContent('Remaining to reach 40 hrs');
  });

  it('writes Required as the target less leave and holidays', async () => {
    stubTimesheetApi({
      capabilities: okCapabilities(),
      week: okWeek({
        countTimeOff: false,
        requiredSeconds: 24 * 3600,
        requiredBreakdown: { baseSeconds: 40 * 3600, holidaySeconds: 8 * 3600, leaveSeconds: 8 * 3600 },
      }),
    });
    await open();
    expect(await screen.findByRole('group', { name: 'Required time' })).toHaveTextContent('40 − 8 leave − 8 holiday');
  });

  it('says so when the week is over the target', async () => {
    stubTimesheetApi({ capabilities: okCapabilities(), week: okWeek({ reportedSeconds: 44 * 3600, availableSeconds: -4 * 3600 }) });
    await open();
    expect(await screen.findByRole('group', { name: 'Available time' })).toHaveTextContent('4 hrs over the target');
  });

  it('opens the settings in a modal for Owners and Admins, and saves there', async () => {
    session.ownerOrAdmin = true;
    const writes: unknown[] = [];
    const reply = (body: unknown) =>
      new Response(JSON.stringify({ done: true, body }), {
        headers: { 'Content-Type': 'application/json' },
      });
    stubTimesheetApi({
      capabilities: okCapabilities({ isOrgAdmin: true }),
      week: okWeek(),
      settings: async request => {
        if (request.method === 'PUT') {
          writes.push(await request.clone().json());
          return reply({});
        }
        if (request.url.includes('/members')) return reply({ total: 0, page: 1, pageSize: 10, members: [] });
        return reply({
          approvalsLocked: false,
          approvalsEnabledAt: null,
          weekStartLocked: false,
          computedWeeklyHours: 40,
          settings: {
            enabled: true,
            weekStartDay: 6,
            weeklyHours: null,
            countTimeOff: true,
            strictSubmit: false,
            submitDeadlineOffsetMin: -1,
            approvalDeadlineOffsetMin: 4319,
            backWeeks: 3,
            forwardWeeks: 3,
            maxOptionalApprovers: 3,
            emailEnabled: true,
            emailOnApprove: false,
            autoRemindMembers: true,
            autoRemindApprovers: true,
            lockApproved: true,
            reportsApprovedOnly: false,
          },
        });
      },
    });
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Timesheet settings' });
    await userEvent.click(await within(dialog).findByRole('switch', { name: 'Strict submit' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Settings saved.')).toBeInTheDocument();
    expect(writes).toEqual([{ strictSubmit: true }]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows members no settings button and no locked preview', async () => {
    stubTimesheetApi({
      capabilities: okCapabilities({ approvalsLocked: true, isApprover: true }),
      week: okWeek(),
    });
    await open('/worklenz/home/my-timesheet?tab=approvals');
    expect(await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['My week']);
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade Now' })).not.toBeInTheDocument();
  });

  it('shows Owners and Admins a preview in the Approvals tab without the plan', async () => {
    stubTimesheetApi({
      capabilities: okCapabilities({ approvalsLocked: true, isApprover: true, isOrgAdmin: true }),
      week: okWeek(),
    });
    const { container } = await open('/worklenz/home/my-timesheet?tab=approvals');
    expect(await screen.findByRole('button', { name: 'Upgrade Now' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['My week', 'Approvals']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the Reports tab, with the compliance report, to someone who manages approvers', async () => {
    const fetchMock = stubTimesheetApi({
      capabilities: okCapabilities({ canManageApprovers: true }),
      week: okWeek(),
    });
    await open('/worklenz/home/my-timesheet?tab=reports');
    expect(await screen.findByRole('tab', { name: 'Reports' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('button', { name: /Export CSV/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([request]) => request.url.endsWith('/timesheets/compliance'))).toBe(true)
    );
  });

  it('shows members no Reports tab', async () => {
    stubTimesheetApi({ capabilities: okCapabilities(), week: okWeek() });
    await open('/worklenz/home/my-timesheet?tab=reports');
    expect(await screen.findByRole('tab', { name: 'My week' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Reports' })).not.toBeInTheDocument();
  });

  it('shows the Approvers tab to someone who manages approvers, and opens it from ?tab=', async () => {
    stubTimesheetApi({
      capabilities: okCapabilities({ canManageApprovers: true }),
      week: okWeek(),
      approvers: () =>
        new Response(JSON.stringify({ done: true, body: { max: 3, people: [], members: [] } }), {
          headers: { 'Content-Type': 'application/json' },
        }),
    });
    await open('/worklenz/home/my-timesheet?tab=approvers');
    expect(await screen.findByText('There are no members for you to manage.')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['My week', 'Approvers', 'Reports']);
  });

  it('hides the Approvers tab when approvals are locked', async () => {
    stubTimesheetApi({
      capabilities: okCapabilities({ canManageApprovers: true, approvalsLocked: true }),
      week: okWeek(),
    });
    await open('/worklenz/home/my-timesheet?tab=approvers');
    expect(await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['My week']);
  });

  it('shows only the My week tab to someone who approves nobody, and ignores an unknown ?tab=', async () => {
    stubTimesheetApi({ capabilities: okCapabilities(), week: okWeek() });
    await open('/worklenz/home/my-timesheet?tab=approvals');
    expect(await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['My week']);
  });

  it('shows no tabs and no content without a timesheet', async () => {
    stubTimesheetApi({ capabilities: okCapabilities({ hasTimesheet: false }), week: okWeek() });
    await open();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.queryByText('Sat 12 Dec – Fri 18 Dec 2026')).not.toBeInTheDocument();
  });

  it('shows a loading state, then an empty state for a week with no time', async () => {
    stubTimesheetApi({ capabilities: okCapabilities(), week: okWeek({ grid: [] }) });
    await open();
    expect(await screen.findByRole('status', { name: 'Loading your timesheet' })).toBeInTheDocument();
    expect(await screen.findByText('No time logged for this week yet.')).toBeInTheDocument();
  });

  it('shows an error with a retry that loads the week', async () => {
    let healthy = false;
    const fetchMock = stubTimesheetApi({
      capabilities: okCapabilities(),
      week: request => (healthy ? (okWeek()(request) as Response) : (failing(request) as Response)),
    });
    await open();
    expect(await screen.findByText('Could not load this week')).toBeInTheDocument();
    healthy = true;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('navigates weeks with ?week= and returns to the current week', async () => {
    const requested: string[] = [];
    stubTimesheetApi({
      capabilities: okCapabilities(),
      week: request => {
        const asked = new URL(request.url).searchParams.get('week');
        requested.push(asked ?? 'current');
        const weekStart = asked ?? '2026-12-12';
        const end = weekStart === '2026-12-05' ? '2026-12-11' : '2026-12-18';
        return okWeek({
          weekStart,
          weekEnd: end,
          window: { ...makeWeek().window, previous: weekStart === '2026-12-05' ? null : '2026-12-05', next: weekStart === '2026-12-05' ? '2026-12-12' : '2026-12-19' },
        })(request) as Response;
      },
    });
    await open();
    await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026');
    await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    expect(await screen.findByText('Sat 5 Dec – Fri 11 Dec 2026')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('?week=2026-12-05');
    expect(screen.getByRole('button', { name: 'Previous week' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'This week' }));
    expect(await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026')).toBeInTheDocument();
    expect(screen.getByTestId('location')).not.toHaveTextContent('week=');
    expect(requested).toEqual(['current', '2026-12-05']); // the current week comes back from the cache
  });

  it('has no accessibility violations once loaded', async () => {
    stubTimesheetApi({ capabilities: okCapabilities(), week: okWeek() });
    const { container } = await open();
    await screen.findByText('Sat 12 Dec – Fri 18 Dec 2026');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no accessibility violations in the error state', async () => {
    stubTimesheetApi({ capabilities: okCapabilities(), week: failing });
    const { container } = await open();
    await screen.findByText('Could not load this week');
    expect(await axe(container)).toHaveNoViolations();
  });
});
