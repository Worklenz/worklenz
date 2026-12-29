import { describe, expect, it, vi } from 'vitest';

vi.mock('@/config/env', () => ({ default: { apiUrl: 'http://localhost' } }));
const get = vi.hoisted(() => vi.fn(async () => ({ data: { done: true, body: [] } })));
vi.mock('../api-client', () => ({ default: { get } }));

import { buildTimeLogsExportUrl } from './reporting-time-logs.api.service';
import { teamLeadReportsApiService } from '../team-lead-reports/team-lead-reports.api.service';

describe('show all logged time', () => {
  const filters = { date_from: '2026-12-01', date_to: '2026-12-31' };

  it('is sent with time log exports only when asked', () => {
    const plain = buildTimeLogsExportUrl({ format: 'csv', mode: 'all', filters });
    expect(plain).not.toContain('show_all_time');
    for (const mode of ['all', 'filtered'] as const) {
      expect(
        buildTimeLogsExportUrl({ format: 'csv', mode, filters: { ...filters, show_all_time: true } })
      ).toContain('show_all_time=true');
    }
  });

  it('is sent with Team Lead reports only when asked', async () => {
    await teamLeadReportsApiService.getTeamTimeLogsSummary('2026-12-01', '2026-12-31');
    expect(get).toHaveBeenLastCalledWith(expect.not.stringContaining('show_all_time'));
    await teamLeadReportsApiService.getTeamTimeLogsSummary('2026-12-01', '2026-12-31', true);
    expect(get).toHaveBeenLastCalledWith(expect.stringContaining('show_all_time=true'));
  });
});
