import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/api/api-client', () => ({ getCsrfToken: () => 'token', ensureCsrfToken: async () => 'token' }));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

import { TimesheetGuard } from './TimesheetGuard';
import { failing, okCapabilities, renderTimesheets, stubTimesheetApi } from '@/features/timesheets/test-support';

const page = <TimesheetGuard><div>timesheet page</div></TimesheetGuard>;

describe('TimesheetGuard', () => {
  it('shows a spinner and does not redirect while capabilities load', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    stubTimesheetApi({
      capabilities: async request => {
        await gate;
        return okCapabilities({ hasTimesheet: false })(request) as Promise<Response>;
      },
    });
    await renderTimesheets(page);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/worklenz/home/my-timesheet');
    expect(screen.queryByText('timesheet page')).not.toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.getByText('elsewhere')).toBeInTheDocument());
  });

  it('redirects to Home when hasTimesheet is false', async () => {
    stubTimesheetApi({ capabilities: okCapabilities({ hasTimesheet: false }) });
    await renderTimesheets(page);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/worklenz/home'));
    expect(screen.queryByText('timesheet page')).not.toBeInTheDocument();
  });

  it('shows the page when hasTimesheet is true', async () => {
    stubTimesheetApi({ capabilities: okCapabilities() });
    await renderTimesheets(page);
    expect(await screen.findByText('timesheet page')).toBeInTheDocument();
  });

  it('shows an error with a retry, and does not redirect, when capabilities fail', async () => {
    const fetchMock = stubTimesheetApi({ capabilities: failing });
    await renderTimesheets(page);
    expect(await screen.findByText('Could not check your timesheet access')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/worklenz/home/my-timesheet');
    const calls = fetchMock.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(calls));
  });
});
