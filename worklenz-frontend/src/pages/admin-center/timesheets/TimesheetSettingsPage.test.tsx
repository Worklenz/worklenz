import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';

const track = vi.hoisted(() => vi.fn());
vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  ensureCsrfToken: async () => 'token',
}));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: track }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  track.mockClear();
});

import TimesheetSettingsPage from './TimesheetSettingsPage';
import { failing, okCapabilities, renderTimesheets, stubTimesheetApi } from '@/features/timesheets/test-support';
import type {
  IMemberSettingsPage,
  ITimesheetSettings,
  ITimesheetSettingsReply,
} from '@/types/timesheets/timesheets.types';

const settings = (overrides: Partial<ITimesheetSettings> = {}): ITimesheetSettings => ({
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
  ...overrides,
});

const reply = (overrides: Partial<ITimesheetSettingsReply> = {}): ITimesheetSettingsReply => ({
  approvalsLocked: false,
  settings: settings(),
  approvalsEnabledAt: '2026-11-01T00:00:00Z',
  weekStartLocked: false,
  computedWeeklyHours: 40,
  ...overrides,
});

const MEMBERS: IMemberSettingsPage = {
  total: 1,
  page: 1,
  pageSize: 10,
  members: [
    {
      userId: 'u-mia',
      name: 'Mia Member',
      email: 'mia@example.com',
      avatarUrl: null,
      weeklyHoursOverride: null,
      exempt: false,
    },
  ],
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stub(current = reply(), write?: () => Response, capabilities = okCapabilities()) {
  const writes: { path: string; body: unknown }[] = [];
  const reads: string[] = [];
  stubTimesheetApi({
    capabilities,
    settings: async request => {
      const url = new URL(request.url);
      const path = url.pathname.split('/timesheets')[1];
      if (request.method === 'PUT') {
        writes.push({ path, body: await request.clone().json() });
        return write ? write() : json(200, { done: true, body: {} });
      }
      reads.push(path + url.search);
      return json(200, { done: true, body: path.endsWith('/members') ? MEMBERS : current });
    },
  });
  return { writes, reads };
}

const ready = () => screen.findByRole('switch', { name: 'Timesheet approvals' });

describe('TimesheetSettingsPage', () => {
  it('shows the four sections, each switch with its description', async () => {
    stub();
    await renderTimesheets(<TimesheetSettingsPage />);
    await ready();
    for (const name of ['Week and hours', 'Deadlines and windows', 'Notifications', 'Reporting'])
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    for (const toggle of screen.getAllByRole('switch').filter(el => el.id.startsWith('ts-')))
      expect(toggle).toHaveAccessibleDescription(/\w/);
    expect(screen.queryByText(/takes effect later/i)).not.toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Weekly hours target' })).toHaveAttribute(
      'placeholder',
      '40'
    );
    expect(screen.getByLabelText('Submission deadline: time')).toHaveValue('23:59');
    expect(screen.getByTitle('Friday')).toBeInTheDocument();
    expect(screen.getByTitle('Monday')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('saves only what changed', async () => {
    const { writes } = stub();
    await renderTimesheets(<TimesheetSettingsPage />);
    await userEvent.click(await screen.findByRole('switch', { name: 'Strict submit' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(writes).toEqual([{ path: '/settings', body: { strictSubmit: true } }]);
  });

  it('shows a refusal and keeps the change', async () => {
    stub(reply(), () => json(422, { done: false, body: { code: 'DEADLINE_ORDER' } }));
    await renderTimesheets(<TimesheetSettingsPage />);
    await userEvent.click(await screen.findByRole('switch', { name: 'Strict submit' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('The approval deadline cannot be before the submission deadline.')
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Strict submit' })).toBeChecked();
  });

  it('locks the week start once timesheets exist, and says why', async () => {
    stub(reply({ weekStartLocked: true }));
    await renderTimesheets(<TimesheetSettingsPage />);
    await ready();
    const select = screen.getByRole('combobox', { name: 'Week starts on' });
    expect(select).toBeDisabled();
    expect(screen.getByText(/Locked: timesheets already exist/)).toBeInTheDocument();
  });

  it.each([
    ['disabled', 'timesheets are off for this workspace'],
    ['exempt', 'you are exempt'],
    ['guest', 'you are a guest in every team'],
    ['no_organization', 'your account is not in a workspace'],
  ] as const)('tells an admin with no timesheet why (%s)', async (reason, text) => {
    stub(reply(), undefined, okCapabilities({ hasTimesheet: false, reason }));
    await renderTimesheets(<TimesheetSettingsPage />);
    expect(await screen.findByText(`You have no timesheet: ${text}.`)).toBeInTheDocument();
  });

  it('shows no hint to an admin who has a timesheet', async () => {
    stub();
    await renderTimesheets(<TimesheetSettingsPage />);
    await screen.findByRole('switch', { name: 'Exempt Mia Member' });
    expect(screen.queryByText(/You have no timesheet/)).not.toBeInTheDocument();
  });

  it('changes a member’s hours and exemption, and searches', async () => {
    const { writes, reads } = stub();
    await renderTimesheets(<TimesheetSettingsPage />);
    const hours = await screen.findByRole('spinbutton', { name: 'Weekly hours for Mia Member' });
    await userEvent.type(hours, '20{Enter}');
    await waitFor(() => expect(writes).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Exempt Mia Member' })).toBeEnabled()
    );
    await userEvent.click(screen.getByRole('switch', { name: 'Exempt Mia Member' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes).toEqual([
      { path: '/settings/members', body: { userId: 'u-mia', weeklyHoursOverride: 20 } },
      { path: '/settings/members', body: { userId: 'u-mia', exempt: true } },
    ]);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search members' }), 'mia{Enter}');
    await waitFor(() => expect(reads).toContain('/settings/members?page=1&pageSize=10&search=mia'));
  });

  it('shows a locked preview on a plan without approvals and tracks the upgrade click', async () => {
    const { reads } = stub(
      reply({ approvalsLocked: true, settings: settings({ enabled: false }) })
    );
    const { container } = await renderTimesheets(<TimesheetSettingsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Upgrade Now' }));
    expect(track).toHaveBeenCalledWith('upgrade_plan_click', {
      source: 'timesheet_settings_preview',
    });
    expect(screen.queryByRole('switch', { name: 'Timesheet approvals' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn timesheets off' })).not.toBeInTheDocument();
    expect(reads).toEqual(['/settings']);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['turned on', false, [['timesheets_enabled', undefined]]],
    ['turned off', true, []],
  ])('tracks timesheets_enabled only when timesheets are %s', async (_name, enabled, events) => {
    stub(reply({ settings: settings({ enabled }) }));
    await renderTimesheets(<TimesheetSettingsPage />);
    await userEvent.click(await ready());
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(track.mock.calls).toEqual(events);
  });

  it('lets a downgraded workspace turn timesheets off', async () => {
    const { writes } = stub(reply({ approvalsLocked: true }));
    await renderTimesheets(<TimesheetSettingsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Turn timesheets off' }));
    await waitFor(() => expect(writes).toEqual([{ path: '/settings', body: { enabled: false } }]));
  });

  it('has no accessibility violations when loaded', async () => {
    stub();
    const { container } = await renderTimesheets(<TimesheetSettingsPage />);
    await ready();
    await screen.findByText('mia@example.com');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows an error with a retry, without accessibility violations', async () => {
    stubTimesheetApi({ settings: failing });
    const { container } = await renderTimesheets(<TimesheetSettingsPage />);
    expect(await screen.findByText('Could not load timesheet settings')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});
