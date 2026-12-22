import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';

vi.mock('@/api/api-client', () => ({ getCsrfToken: () => 'token', ensureCsrfToken: async () => 'token' }));
vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

import { WeekNavigator } from './WeekNavigator';
import { makeWeek, renderTimesheets } from '@/features/timesheets/test-support';

const week = makeWeek();
const show = (overrides: Partial<typeof week.window> = {}, onSelectWeek = vi.fn(), busy = false) =>
  renderTimesheets(
    <WeekNavigator
      weekStart={week.weekStart}
      weekEnd={week.weekEnd}
      window={{ ...week.window, ...overrides }}
      busy={busy}
      onSelectWeek={onSelectWeek}
    />
  );

describe('WeekNavigator', () => {
  it('shows the Saturday to Friday label', async () => {
    await show();
    expect(screen.getByText('Sat 12 Dec – Fri 18 Dec 2026')).toBeInTheDocument();
  });

  it('goes to the previous and next weeks the API names', async () => {
    const onSelectWeek = vi.fn();
    await show({}, onSelectWeek);
    await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next week' }));
    expect(onSelectWeek.mock.calls).toEqual([['2026-12-05'], ['2026-12-19']]);
  });

  it('disables previous at the earliest edge and next at the latest edge', async () => {
    await show({ previous: null, next: null });
    expect(screen.getByRole('button', { name: 'Previous week' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next week' })).toBeDisabled();
  });

  it('disables This week on the current week and enables it elsewhere', async () => {
    const { unmount } = await show();
    expect(screen.getByRole('button', { name: 'This week' })).toBeDisabled();
    unmount();
    const onSelectWeek = vi.fn();
    await show({ currentWeekStart: '2026-12-19' }, onSelectWeek);
    await userEvent.click(screen.getByRole('button', { name: 'This week' }));
    expect(onSelectWeek).toHaveBeenCalledWith('2026-12-19');
  });

  it('disables every button while another week loads', async () => {
    await show({}, vi.fn(), true);
    for (const name of ['Previous week', 'This week', 'Next week']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('is reachable by keyboard', async () => {
    const onSelectWeek = vi.fn();
    await show({}, onSelectWeek);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Previous week' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onSelectWeek).toHaveBeenCalledWith('2026-12-05');
  });

  it('has no accessibility violations', async () => {
    const { container } = await show();
    expect(await axe(container)).toHaveNoViolations();
  });
});
