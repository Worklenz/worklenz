import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Profiler } from 'react';

vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) => selector({
    themeReducer: { mode: 'light' },
    adminCenterReducer: { workPolicySettings: {
      utilization_optimal_min_threshold_percent: 80,
      utilization_optimal_max_threshold_percent: 100,
    } },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string | number>) =>
      (options?.defaultValue as string ?? key).replace(/{{(\w+)}}/g, (_, name: string) => String(options?.[name])),
  }),
}));

vi.mock('@/shared/antd-imports', async () => {
  const React = await import('react');
  const Container = ({ children, title }: { children?: React.ReactNode; title?: React.ReactNode }) => <div>{title}{children}</div>;
  const Button = ({ children, onClick }: { children?: React.ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button>;
  const Modal = ({ children, title, open }: { children?: React.ReactNode; title?: React.ReactNode; open?: boolean }) => open ? <div role="dialog">{title}{children}</div> : null;
  return {
    Card: Container, Flex: Container, Tooltip: Container, Button, Modal,
    Typography: { Paragraph: Container, Text: Container },
    Progress: () => null, Skeleton: () => null,
    EyeOutlined: () => null, EyeInvisibleOutlined: () => null,
  };
});

import TotalTimeUtilization from './total-time-utilization';

describe('utilization summary', () => {
  it('never displays the previous capacity with newly logged hours', () => {
    const snapshots: string[] = [];
    const wrap = (logged: string, capacity: string, loading: boolean) => (
      <Profiler id="summary" onRender={() => snapshots.push(document.body.textContent ?? '')}>
        <TotalTimeUtilization showToggleButton={false} loading={loading} totals={{
          total_time_logs: logged, total_estimated_hours: capacity,
          total_utilization: ((Number(logged) / Number(capacity)) * 100).toFixed(2),
        }} />
      </Profiler>
    );
    const rendered = render(wrap('100', '1120', false));
    rendered.rerender(wrap('100', '1120', true));
    snapshots.length = 0;
    rendered.rerender(wrap('707.35', '784', false));

    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.every(snapshot => !snapshot.includes('1120.0h'))).toBe(true);
    expect(snapshots.at(-1)).toContain('784.0h');
    expect(snapshots.at(-1)).toContain('90.22%');
  });

  it('shows the configured lower boundary in the under-utilization label', () => {
    render(<TotalTimeUtilization showToggleButton={false} totals={{
      total_time_logs: '707.35', total_estimated_hours: '1120', total_utilization: '63.2',
      utilization_thresholds: { min: 80, max: 100 },
    }} />);

    expect(screen.getByText('Under-utilized (Under 80%)')).toBeTruthy();
    expect(screen.queryByText('Under-utilized (Under 90%)')).toBeNull();
  });

  it('compares only the time inside the capacity period and reports later changes', () => {
    render(<TotalTimeUtilization showToggleButton={false} totals={{
      total_time_logs: '92', utilization_time_logs: '85', total_estimated_hours: '100', total_utilization: '85.0',
      utilization_thresholds: { min: 80, max: 100 }, full_period_capacity_hours: '160',
      capacity_through: '2026-12-02', generated_at: '2026-12-03T06:00:00.000Z', changed_entries: 3,
    }} />);

    expect(screen.getByText('Within target capacity')).toBeTruthy();
    expect(screen.getByText('-15.0h')).toBeTruthy();
    expect(screen.getByText('Capacity counted through 2026-12-02. Full period: 160 h.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('3');
  });

  it('shows the working-day calculation and time-off deduction', () => {
    render(<TotalTimeUtilization showToggleButton={false} totals={{
      total_time_logs: '871.93', total_estimated_hours: '928',
      capacity_breakdown: [{ team_id: 'team', team_name: 'Team 1', member_count: 6,
        working_days: 20, hours_per_day: 8, capacity_before_time_off: 960,
        scheduled_working_days: 21, holiday_working_days: 1,
        time_off_hours: 32, total_capacity: 928 }],
    }} />);

    fireEvent.click(screen.getByRole('button', { name: 'View breakdown' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Scheduled working days: 21 − holidays on working days: 1 = working days after holidays: 20')).toBeTruthy();
    expect(screen.getByText('Working days: 20 × hours per day: 8 × members: 6 = 960 hours')).toBeTruthy();
    expect(screen.getByText('−32 h')).toBeTruthy();
    expect(screen.getAllByText('928 h')).toHaveLength(2);
  });

  it('uses the backend status where the rounded percentage sits on a threshold', () => {
    render(<TotalTimeUtilization showToggleButton={false} totals={{
      total_time_logs: '110.04', total_estimated_hours: '100', total_utilization: '110.0',
      utilization_state: 'over', utilization_thresholds: { min: 90, max: 110 },
    }} />);

    expect(screen.getByText('Over-utilized (Over 110%)')).toBeTruthy();
  });

  it('shows no percentage or period note when the response has neither', () => {
    render(<TotalTimeUtilization showToggleButton={false} totals={{
      total_time_logs: '1', total_estimated_hours: '0', total_utilization: '100+',
      generated_at: '2026-12-03T06:00:00.000Z',
    }} />);

    expect(screen.getByText('No expected capacity')).toBeTruthy();
    expect(screen.queryByText(/This period has not started/)).toBeNull();
  });
});
