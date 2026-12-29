import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';

vi.mock('@/api/api-client', () => ({ getCsrfToken: () => 'token', ensureCsrfToken: async () => 'token' }));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

import { TimesheetComplianceReport } from './TimesheetComplianceReport';
import { failing, renderTimesheets, stubTimesheetApi } from '@/features/timesheets/test-support';
import type { IComplianceReport } from '@/types/timesheets/timesheets.types';

const counts = (overrides = {}) => ({
  members: 3,
  due: 12,
  onTime: 8,
  late: 2,
  missing: 1,
  approved: 7,
  rejected: 1,
  approvalLagSeconds: 36 * 3600,
  ...overrides,
});

const report = (overrides: Partial<IComplianceReport> = {}): IComplianceReport => ({
  from: '2026-11-21',
  to: '2026-12-12',
  scope: 'organization',
  teams: [{ teamId: 't-a', name: 'Team A', ...counts() }],
  total: counts({ approvalLagSeconds: null }),
  ...overrides,
});

const reply = (body: IComplianceReport) => () =>
  new Response(JSON.stringify({ done: true, body }), {
    headers: { 'Content-Type': 'application/json' },
  });

const cells = (name: RegExp) =>
  within(screen.getByRole('row', { name }))
    .getAllByRole('cell')
    .map(cell => cell.textContent);

describe('TimesheetComplianceReport', () => {
  it('shows each team, the total and the approval lag', async () => {
    const fetchMock = stubTimesheetApi({ compliance: reply(report()) });
    const { container } = await renderTimesheets(<TimesheetComplianceReport />);
    await screen.findByText('Team A');
    expect(cells(/Team A/)).toEqual(['Team A', '3', '12', '8', '2', '1', '7', '1', '1.5 days']);
    expect(cells(/^Total/)).toEqual(['Total', '3', '12', '8', '2', '1', '7', '1', '—']);
    expect(screen.getByText(/counts once in the total/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0].url).toMatch(/\/timesheets\/compliance$/);
    expect(await axe(container, { rules: { 'empty-table-header': { enabled: false } } })).toHaveNoViolations();
  });

  it('tells a Team Lead that only their reports are counted', async () => {
    stubTimesheetApi({ compliance: reply(report({ scope: 'reports' })) });
    await renderTimesheets(<TimesheetComplianceReport />);
    expect(await screen.findByText(/Only the people who report to you/)).toBeInTheDocument();
  });

  it('says when the report cannot be loaded and disables the export', async () => {
    stubTimesheetApi({ compliance: failing });
    await renderTimesheets(<TimesheetComplianceReport />);
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeDisabled();
  });
});
