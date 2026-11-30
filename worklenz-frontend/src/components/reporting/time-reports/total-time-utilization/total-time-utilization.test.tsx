import { render, screen } from '@testing-library/react';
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
    t: (key: string, options?: { defaultValue?: string; min?: number; max?: number }) =>
      (options?.defaultValue ?? key)
        .replace('{{min}}', String(options?.min))
        .replace('{{max}}', String(options?.max)),
  }),
}));

vi.mock('@/shared/antd-imports', async () => {
  const React = await import('react');
  const Container = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    Card: Container, Flex: Container, Tooltip: Container, Button: Container,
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
          total_time_logs: logged, total_estimated_hours: capacity, total_utilization: '0',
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
      total_time_logs: '707.35', total_estimated_hours: '1120', total_utilization: '63.16',
    }} />);

    expect(screen.getByText('Under-utilized (Under 80%)')).toBeTruthy();
    expect(screen.queryByText('Under-utilized (Under 90%)')).toBeNull();
  });
});
