import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import dayjs from 'dayjs';
import TeamTimeOff from './TeamTimeOff';

// No i18n instance in tests: resolve each key to its `defaultValue`, interpolating {{vars}}.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options: Record<string, unknown> = {}) =>
      String(options.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) =>
        String(options[name] ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

const timeOffQuery = vi.hoisted(() => vi.fn());
vi.mock('@/api/schedule/scheduleApi', () => ({ useFetchTimeOffQuery: timeOffQuery }));
vi.mock('@/components/CustomAvatar', () => ({ default: () => null }));

const day = (offset: number) => dayjs().add(offset, 'day').format('YYYY-MM-DD');

const entry = (id: string, name: string, start: number, end: number) => ({
  id,
  team_member_id: `tm-${id}`,
  member_name: name,
  member_email: `${id}@example.com`,
  member_avatar: null,
  start_date: day(start),
  end_date: day(end),
  reason: null,
  is_full_day: true,
  hours_off: null,
  type: 'vacation',
});

const countFor = (title: string) =>
  within(screen.getByText(title).closest('.ant-statistic') as HTMLElement).getByText(/^\d+$/)
    .textContent;

describe('TeamTimeOff', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    timeOffQuery.mockReturnValue({
      data: { body: [entry('a', 'Alice', 0, 2), entry('b', 'Bob', -10, -9)] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
  });

  it('asks only for the active team', () => {
    render(<TeamTimeOff />);

    expect(timeOffQuery).toHaveBeenCalledWith({ activeTeamOnly: true }, expect.anything());
  });

  it('applies the member filter to the counts', async () => {
    timeOffQuery.mockReturnValue({
      data: { body: [entry('a', 'Alice', 0, 2), entry('c', 'Carol', 0, 0)] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<TeamTimeOff />);
    expect(countFor('Off today')).toBe('2');

    await userEvent.click(screen.getByRole('combobox', { name: 'Member' }));
    await userEvent.click(screen.getByTitle('Carol'));

    expect(countFor('Off today')).toBe('1');
  });

  it('moves on to the next day at midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(dayjs().startOf('day').add(23, 'hour').add(59, 'minute').toDate());
    timeOffQuery.mockReturnValue({
      data: { body: [entry('a', 'Alice', 0, 0)] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<TeamTimeOff />);
    expect(countFor('Off today')).toBe('1');

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 1000);
    });

    expect(countFor('Off today')).toBe('0');
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
  });

  it('shows upcoming time off first and past entries on request', async () => {
    render(<TeamTimeOff />);

    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('3 days')).toBeInTheDocument();
    expect(screen.queryByText('Bob')).not.toBeInTheDocument();

    await userEvent.click(screen.getByText('Past'));

    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
  });
});
