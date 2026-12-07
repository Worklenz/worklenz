import { describe, expect, it, vi } from 'vitest';
import { buildPortfolioExportUrl } from './portfolio.api.service';

vi.mock('@/config/env', () => ({ default: { apiUrl: 'https://runtime-api.example.com' } }));
vi.mock('../api-client', () => ({ getCsrfToken: vi.fn(), ensureCsrfToken: vi.fn() }));

describe('portfolio export', () => {
  it('uses the configured API URL and selected period', () => {
    expect(buildPortfolioExportUrl({ period: 'quarterly', year: 2026, quarter: 2 }, 'detailed')).toBe(
      'https://runtime-api.example.com/api/v1/reporting-export/portfolio?period=quarterly&year=2026&quarter=2&type=detailed'
    );
  });

  it('sends the archived choice only when archived projects are left out', () => {
    const selection = { period: 'yearly' as const, year: 2026 };
    expect(buildPortfolioExportUrl({ ...selection, includeArchived: true }, 'summary')).not.toContain('archived');
    expect(buildPortfolioExportUrl({ ...selection, includeArchived: false }, 'summary')).toContain('archived=false');
  });
});
