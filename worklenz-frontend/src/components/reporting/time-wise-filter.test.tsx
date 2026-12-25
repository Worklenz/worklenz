import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { formatResolvedRange, getDatePresetRange } from '@/utils/date-presets';

describe('report date filter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 10, 12));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const preset = (key: 'today' | 'yesterday' | 'last_7_days') => {
    const range = getDatePresetRange(key)!;
    return [range.from, range.to];
  };
  const useRange = (duration: string, dateRange: string[]) => {
    mocks.duration = duration;
    mocks.dateRange = dateRange;
  };
  const label = () => screen.getAllByRole('button')[0].textContent;
  const lastSevenDaysLabel = () => {
    const [from, to] = preset('last_7_days');
    return `lastSevenDaysText (${formatResolvedRange({ from, to })})`;
  };

  it('labels each preset', () => {
    const cases: [string, () => string[], () => string][] = [
      ['TODAY', () => preset('today'), () => 'todayText'],
      ['ALL_TIME', () => ['2025-11-10', '2026-11-10'], () => 'allTimeText'],
      ['YESTERDAY', () => preset('yesterday'), () => 'yesterdayText (Nov 9, 2026)'],
      ['LAST_WEEK', () => preset('last_7_days'), lastSevenDaysLabel],
    ];
    for (const [duration, dateRange, expected] of cases) {
      useRange(duration, dateRange());
      const view = render(<TimeWiseFilter />);
      expect(label()).toBe(expected());
      view.unmount();
    }
  });

  it('follows a preset or custom range chosen by another filter', () => {
    useRange('LAST_WEEK', preset('last_7_days'));
    const view = render(<TimeWiseFilter />);

    useRange('YESTERDAY', preset('yesterday'));
    view.rerender(<TimeWiseFilter />);
    expect(label()).toBe('yesterdayText (Nov 9, 2026)');

    useRange('YESTERDAY', ['2026-11-01', '2026-11-22']);
    view.rerender(<TimeWiseFilter />);
    expect(label()).toBe('Nov 1, 2026 – Nov 22, 2026');
  });

  it('dispatches a custom range only after the user applies it', () => {
    useRange('LAST_WEEK', preset('last_7_days'));
    render(<TimeWiseFilter />);
    mocks.dispatch.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Choose dates' }));
    expect(label()).toBe(lastSevenDaysLabel());
    expect(mocks.dispatch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'filterButton' }));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'reporting/setDateRange',
        payload: ['2026-11-01', '2026-11-22'],
      })
    );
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
