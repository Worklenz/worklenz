import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const selected = [{ id: 'selected', selected: true }];
  return {
    getMemberTimeSheets: vi.fn(),
    state: {
      timeReportsOverviewReducer: {
        teams: selected, departments: selected, practices: selected, categories: selected,
        projects: selected, members: selected, utilization: [], billable: {}, archived: false,
      },
      reportingReducer: { duration: 'LAST_WEEK', dateRange: ['2026-11-01', '2026-11-30'] },
      adminCenterReducer: { workPolicySettings: null },
      themeReducer: { mode: 'light' },
      approvedOnlyReducer: { showAll: false },
    },
  };
});

vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: (selector: (state: unknown) => unknown) => selector(mocks.state) }));
vi.mock('@/api/reporting/reporting.timesheet.api.service', () => ({
  reportingTimesheetApiService: { getMemberTimeSheets: mocks.getMemberTimeSheets },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/antd-imports', () => ({ Spin: () => null, Empty: () => null }));
vi.mock('react-chartjs-2', () => ({ Bar: () => null }));
vi.mock('chart.js', () => ({
  Chart: { register: vi.fn() }, CategoryScale: {}, LinearScale: {}, BarElement: {},
  Title: {}, Tooltip: {}, Legend: {},
}));
vi.mock('chartjs-plugin-datalabels', () => ({ default: {} }));

import MembersTimeSheet from './MembersTimeSheet';

describe('member timesheet requests', () => {
  afterEach(() => {
    vi.useRealTimers();
    mocks.getMemberTimeSheets.mockReset();
    mocks.state.approvedOnlyReducer.showAll = false;
  });

  it('asks for all logged time only when chosen, and hands the meta to the page', async () => {
    vi.useFakeTimers();
    const meta = { applied: false, can_show_all: true, pending_seconds: 3600 };
    mocks.getMemberTimeSheets.mockResolvedValue({
      done: true,
      body: { filteredRows: [], totals: {} },
      approved_only: meta,
    });
    const onApprovedOnly = vi.fn();
    const sheet = () => <MembersTimeSheet onTotalsUpdate={vi.fn()} onApprovedOnly={onApprovedOnly} />;
    const view = render(sheet());
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(mocks.getMemberTimeSheets.mock.calls[0][0]).not.toHaveProperty('show_all_time');
    expect(onApprovedOnly).toHaveBeenLastCalledWith(meta);

    mocks.state.approvedOnlyReducer.showAll = true;
    view.rerender(sheet());
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(mocks.getMemberTimeSheets.mock.lastCall?.[0]).toHaveProperty('show_all_time', true);
  });

  it('ignores an older report response after a new date range is selected', async () => {
    vi.useFakeTimers();
    const pending: Array<(value: unknown) => void> = [];
    mocks.getMemberTimeSheets.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    const onTotalsUpdate = vi.fn();
    const onLoadingChange = vi.fn();
    const view = render(<MembersTimeSheet onTotalsUpdate={onTotalsUpdate} onLoadingChange={onLoadingChange} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });

    mocks.state.reportingReducer.dateRange = ['2026-11-01', '2026-11-22'];
    view.rerender(<MembersTimeSheet onTotalsUpdate={onTotalsUpdate} onLoadingChange={onLoadingChange} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(pending).toHaveLength(2);

    const response = (capacity: string) => ({ done: true, body: { filteredRows: [], totals: {
      total_time_logs: '707.35', total_estimated_hours: capacity, total_utilization: '0',
    } } });
    await act(async () => { pending[1](response('784')); });
    await act(async () => { pending[0](response('1120')); });

    expect(onTotalsUpdate).toHaveBeenCalledTimes(1);
    expect(onTotalsUpdate).toHaveBeenCalledWith(expect.objectContaining({ total_estimated_hours: '784' }));
  });
});
