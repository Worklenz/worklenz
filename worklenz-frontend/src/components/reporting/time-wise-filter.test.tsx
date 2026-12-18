import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import dayjs from 'dayjs';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  dateRange: ['2026-11-01', '2026-11-30'],
  duration: 'LAST_WEEK',
}));
vi.mock('@/shared/constants', () => ({
  durations: [
    { key: 'TODAY', label: 'todayText', dates: '2026-11-10' },
    { key: 'YESTERDAY', label: 'yesterdayText', dates: '2026-11-09' },
    { key: 'LAST_WEEK', label: 'lastSevenDaysText', dates: '2026-11-01 - 2026-11-30' },
    { key: 'ALL_TIME', label: 'allTimeText', dates: '' },
  ],
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) => selector({
    themeReducer: { mode: 'light' },
    reportingReducer: { duration: mocks.duration, dateRange: mocks.dateRange },
  }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));
vi.mock('@/shared/antd-imports', async () => {
  const React = await import('react');
  const Container = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const Button = ({ children, onClick, disabled }: { children?: React.ReactNode; onClick?: () => void; disabled?: boolean }) =>
    <button onClick={onClick} disabled={disabled}>{children}</button>;
  const Dropdown = ({ children, popupRender }: { children?: React.ReactNode; popupRender: () => React.ReactNode }) =>
    <div>{children}{popupRender()}</div>;
  const RangePicker = ({ onChange }: { onChange: (dates: [dayjs.Dayjs, dayjs.Dayjs]) => void }) =>
    <button onClick={() => onChange([dayjs('2026-11-01'), dayjs('2026-11-22')])}>Choose dates</button>;
  return {
    Button, Card: Container, DatePicker: { RangePicker }, Divider: Container, Dropdown,
    Flex: Container, List: Container, Typography: { Text: Container }, Space: Container,
    DownOutlined: () => null, CalendarOutlined: () => null, CheckOutlined: () => null,
  };
});

import TimeWiseFilter from './time-wise-filter';
import { getDatePresetRange } from '@/utils/date-presets';

describe('report date filter', () => {
  it.each([
    ['TODAY', ['2026-11-10', '2026-11-10'], 'todayText'],
    ['ALL_TIME', ['2025-11-10', '2026-11-10'], 'allTimeText'],
    ['YESTERDAY', ['2026-11-09', '2026-11-09'], 'yesterdayText (Nov 9, 2026)'],
    ['LAST_WEEK', ['2026-11-04', '2026-11-10'], 'lastSevenDaysText (Nov 4, 2026 – Nov 10, 2026)'],
  ])('labels the %s preset', (duration, dateRange, label) => {
    mocks.duration = duration;
    mocks.dateRange = dateRange;

    render(<TimeWiseFilter />);

    expect(screen.getByRole('button', { name: label })).toBeTruthy();
  });

  it('shows a custom range only after the user applies it', () => {
    mocks.duration = 'LAST_WEEK';
    render(<TimeWiseFilter />);
    mocks.dispatch.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Choose dates' }));
    expect(screen.queryByText('Nov 1, 2026 – Nov 22, 2026')).toBeNull();
    expect(mocks.dispatch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'filterButton' }));
    expect(screen.getByText('Nov 1, 2026 – Nov 22, 2026')).toBeTruthy();
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'reporting/setDateRange' }));
  });
});

describe('report date filter left open overnight', () => {
  const lastSevenDays = () => {
    const range = getDatePresetRange('last_7_days')!;
    return [range.from, range.to];
  };

  it.each([
    ['moves a preset range to the new day', true],
    ['leaves a custom range as chosen', false],
  ])('%s', (_name, followsPreset) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 10, 23, 59, 30));
    mocks.dateRange = followsPreset ? lastSevenDays() : ['2026-01-01', '2026-01-02'];
    render(<TimeWiseFilter />);
    mocks.dispatch.mockClear();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    if (followsPreset) {
      expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ payload: lastSevenDays() }));
    } else {
      expect(mocks.dispatch).not.toHaveBeenCalled();
    }
    vi.useRealTimers();
  });
});
