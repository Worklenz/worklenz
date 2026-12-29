import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  role: { hasTimesheet: true, isApprover: false },
  get: vi.fn(),
  put: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/features/timesheets/useTimesheetRole', () => ({ useTimesheetRole: () => mocks.role }));
vi.mock('@/api/settings/profile/profile-settings.api.service', () => ({
  profileSettingsApiService: {
    getTimesheetEmailSettings: mocks.get,
    updateTimesheetEmailSettings: mocks.put,
  },
}));

import { TimesheetEmailSettings } from './TimesheetEmailSettings';

const ON = { timesheet_approval_emails: true, timesheet_reminder_emails: true };
const toggle = (name: string) => screen.getByRole('switch', { name });

afterEach(cleanup);
beforeEach(() => {
  mocks.role = { hasTimesheet: true, isApprover: false };
  mocks.get.mockReset().mockResolvedValue({ done: true, body: ON });
  mocks.put
    .mockReset()
    .mockImplementation(async change => ({ done: true, body: { ...ON, ...change } }));
});

describe('timesheet email switches', () => {
  it('shows both switches and the note that rejection emails always send', async () => {
    render(<TimesheetEmailSettings />);
    await waitFor(() => expect(toggle('Timesheet approval emails')).toBeChecked());
    expect(toggle('Timesheet reminder emails')).toBeChecked();
    expect(screen.getByText(/Rejection emails are always sent/)).toBeInTheDocument();
  });

  it.each([
    ['Timesheet approval emails', 'timesheet_approval_emails'],
    ['Timesheet reminder emails', 'timesheet_reminder_emails'],
  ])('saves only %s when it is switched', async (name, key) => {
    render(<TimesheetEmailSettings />);
    await waitFor(() => expect(toggle(name)).toBeEnabled());
    await userEvent.click(toggle(name));
    expect(mocks.put).toHaveBeenCalledWith({ [key]: false });
    await waitFor(() => expect(toggle(name)).not.toBeChecked());
  });

  it('keeps the old value when the save fails', async () => {
    mocks.put.mockRejectedValue(new Error('offline'));
    render(<TimesheetEmailSettings />);
    await waitFor(() => expect(toggle('Timesheet approval emails')).toBeEnabled());
    await userEvent.click(toggle('Timesheet approval emails'));
    expect(
      await screen.findByText('Could not save your timesheet email settings.')
    ).toBeInTheDocument();
    expect(toggle('Timesheet approval emails')).toBeChecked();
  });

  it('shows for an approver without a timesheet, and not at all without either', async () => {
    mocks.role = { hasTimesheet: false, isApprover: true };
    render(<TimesheetEmailSettings />);
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    cleanup();
    mocks.get.mockClear();
    mocks.role = { hasTimesheet: false, isApprover: false };
    const { container } = render(<TimesheetEmailSettings />);
    expect(container).toBeEmptyDOMElement();
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
