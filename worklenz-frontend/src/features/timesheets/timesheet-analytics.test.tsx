import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const track = vi.hoisted(() => vi.fn());

vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  ensureCsrfToken: async () => 'token',
}));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => ({ id: 'u1' }) }),
}));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: track }),
}));
vi.mock('@/components/upgrade/FeatureUpgradePreview', () => ({
  default: ({ onCtaClick }: { onCtaClick: () => void }) => (
    <button onClick={onCtaClick}>Upgrade</button>
  ),
}));

import { TimesheetUpgradePreview } from '@/components/upgrade/TimesheetUpgradePreview';
import { SubmitModal } from '@/pages/timesheets/my-week/SubmitModal';
import { TimesheetsPage } from '@/pages/timesheets/TimesheetsPage';
import {
  makeQueue,
  makeRow,
  makeWeek,
  okCapabilities,
  renderTimesheets,
  stubTimesheetApi,
} from './test-support';

vi.setConfig({ testTimeout: 30000 });
// Braces matter: a returned function would be run as teardown.
beforeEach(() => {
  track.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const H = 3600;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (body: unknown = {}) => json(200, { done: true, body });
const refused = () => json(409, { done: false, body: { code: 'INVALID_STATE' } });

const SAM = makeRow({
  member: { id: 'u-sam', name: 'Sam Member', avatarUrl: null },
  timesheetId: 'ts-sam',
  reportedSeconds: 8 * H,
  short: true,
});
const OLA = makeRow({
  member: { id: 'u-ola', name: 'Ola Open', avatarUrl: null },
  timesheetId: null,
  status: 'open',
  version: null,
});

const approvals = async (post: (path: string) => Response) => {
  stubTimesheetApi({
    capabilities: okCapabilities({ isApprover: true }),
    approvals: request => {
      const path = new URL(request.url).pathname.split('/approvals')[1] ?? '';
      if (request.method === 'POST') return post(path);
      if (path === '/pending-count') return ok({ count: 2 });
      return ok(makeQueue([makeRow(), SAM, OLA]));
    },
  });
  await renderTimesheets(<TimesheetsPage />, {
    route: '/worklenz/home/my-timesheet?tab=approvals',
  });
  await screen.findByRole('button', { name: 'Approve Mia Member' });
};
const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const events = () => track.mock.calls;

describe('approver events', () => {
  it('approve: not bulk, not short', async () => {
    await approvals(() => ok());
    await click('Approve Mia Member');
    await waitFor(() =>
      expect(events()).toEqual([['timesheet_approved', { bulk: false, short: false }]])
    );
  });

  it('bulk approve: one per approved week, with its short flag; a refused week sends none', async () => {
    await approvals(() =>
      ok({
        results: [
          { id: 'ts-mia', ok: true },
          { id: 'ts-sam', ok: false, code: 'SHORT_NEEDS_CONFIRM', missingSeconds: 32 * H },
        ],
      })
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await click(/Approve selected/);
    await waitFor(() =>
      expect(events()).toEqual([['timesheet_approved', { bulk: true, short: false }]])
    );
  });

  it('a short week confirmed after a single approve is short and not bulk', async () => {
    let asked = false;
    await approvals(() => {
      if (asked) return ok();
      asked = true;
      return json(422, {
        done: false,
        body: { code: 'SHORT_NEEDS_CONFIRM', missingSeconds: 32 * H },
      });
    });
    await click('Approve Sam Member');
    const confirm = await screen.findByRole('dialog');
    expect(events()).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: /Approve/ }));
    await waitFor(() =>
      expect(events()).toEqual([['timesheet_approved', { bulk: false, short: true }]])
    );
  });

  it('reject and manual reminder', async () => {
    await approvals(path =>
      ok(path === '/remind' ? { results: [{ userId: 'u-ola', ok: true }] } : {})
    );
    await click('Reject Mia Member');
    const modal = await screen.findByRole('dialog');
    await userEvent.type(within(modal).getByRole('textbox'), 'Missing Friday');
    await userEvent.click(within(modal).getByRole('button', { name: /Reject/ }));
    await waitFor(() => expect(events()).toEqual([['timesheet_rejected', undefined]]));

    track.mockReset();
    await click('Remind Ola Open');
    await waitFor(() =>
      expect(events()).toEqual([['timesheet_reminder_sent', { type: 'manual' }]])
    );
  });

  it('a refused action sends nothing', async () => {
    await approvals(() => refused());
    await click('Approve Mia Member');
    await screen.findByText(/The status of this week has changed/);
    expect(events()).toEqual([]);
  });

  it('a failing tracker does not turn a done action into an error', async () => {
    track.mockImplementation(() => {
      throw new Error('mixpanel down');
    });
    await approvals(() => ok());
    await click('Approve Mia Member');
    expect(await screen.findByText("Approved Mia Member's week.")).toBeInTheDocument();
  });
});

describe('member and upgrade events', () => {
  it.each([
    [30 * H, true],
    [40 * H, false],
  ])('submit with %i reported seconds: short %s', async (reportedSeconds, short) => {
    stubTimesheetApi({ submit: () => ok() });
    const onClose = vi.fn();
    await renderTimesheets(<SubmitModal week={makeWeek({ reportedSeconds })} onClose={onClose} />);
    await click('Submit');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(events()).toEqual([['timesheet_submitted', { short }]]);
  });

  it('a refused submit sends nothing', async () => {
    stubTimesheetApi({ submit: () => refused() });
    const week = makeWeek({ reportedSeconds: 40 * H });
    await renderTimesheets(<SubmitModal week={week} onClose={vi.fn()} />);
    await click('Submit');
    await screen.findByRole('alert');
    expect(events()).toEqual([]);
  });

  it('the upgrade prompt: shown once, then clicked', async () => {
    await renderTimesheets(<TimesheetUpgradePreview source="timesheet_approvals_preview" />);
    await click('Upgrade');
    expect(events()).toEqual([
      ['upgrade_prompt_shown', { source: 'timesheet_approvals_preview' }],
      ['upgrade_plan_click', { source: 'timesheet_approvals_preview' }],
    ]);
  });
});
