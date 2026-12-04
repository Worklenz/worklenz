import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import dayjs from 'dayjs';

const mocks = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock('@/shared/constants', () => ({
  durations: [{ key: 'LAST_WEEK', label: 'lastSevenDaysText', dates: '2026-11-01 - 2026-11-30' }],
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) => selector({
    themeReducer: { mode: 'light' },
    reportingReducer: { duration: 'LAST_WEEK', dateRange: ['2026-11-01', '2026-11-30'] },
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

describe('report date filter', () => {
  it('shows a custom range only after the user applies it', () => {
    render(<TimeWiseFilter />);
    mocks.dispatch.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Choose dates' }));
    expect(screen.queryByText('26-11-01 - 26-11-22')).toBeNull();
    expect(mocks.dispatch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'filterButton' }));
    expect(screen.getByText('26-11-01 - 26-11-22')).toBeTruthy();
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'reporting/setDateRange' }));
  });
});
