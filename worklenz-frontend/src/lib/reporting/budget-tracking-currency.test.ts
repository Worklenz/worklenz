import { describe, expect, it } from 'vitest';
import {
  buildBudgetTrackingCurrencyCsv,
  convertBudgetTrackingSeries,
  needsCurrencyConversion,
} from './budget-tracking-currency';
import type { BudgetTrackingSeriesResponse } from '@/types/reporting/analytics-budget-tracking.types';

const series: BudgetTrackingSeriesResponse = {
  projects: [
    {
      project_id: 'usd-project',
      project_name: 'USD project',
      color_code: '#1890ff',
      client_name: null,
      currency: 'USD',
      budget: 75,
      spent: 30,
      remaining: 45,
      burn_pct: 40,
      alert: 'ok',
      has_budget: true,
    },
    {
      project_id: 'cad-project',
      project_name: 'CAD project',
      color_code: '#52c41a',
      client_name: null,
      currency: 'CAD',
      budget: 50,
      spent: 60,
      remaining: -10,
      burn_pct: 120,
      alert: 'high',
      has_budget: true,
    },
  ],
  kpis: {
    total_budget: 125,
    spent: 90,
    remaining: 35,
    over_budget_count: 1,
    utilization_pct: 72,
  },
  meta: { project_count: 2 },
  last_updated_at: '2025-01-01T00:00:00Z',
};

describe('convertBudgetTrackingSeries', () => {
  it('converts project amounts and recomputes KPIs in the organization currency', () => {
    const converted = convertBudgetTrackingSeries(series, 'CAD', { USD: 0.75 });

    expect(converted?.projects.map(project => project.currency)).toEqual(['CAD', 'CAD']);
    expect(converted?.projects.map(project => project.budget)).toEqual([100, 50]);
    expect(converted?.projects.map(project => project.spent)).toEqual([40, 60]);
    expect(converted?.kpis).toEqual({
      total_budget: 150,
      spent: 100,
      remaining: 50,
      over_budget_count: 1,
      utilization_pct: 67,
    });
  });

  it('returns null when a project currency has no usable exchange rate', () => {
    expect(convertBudgetTrackingSeries(series, 'EUR', { USD: 0.9 })).toBeNull();
  });

  it('converts same-currency projects without exchange rates', () => {
    const sameCurrency: BudgetTrackingSeriesResponse = {
      ...series,
      projects: [series.projects[0]],
    };

    expect(needsCurrencyConversion(sameCurrency, 'usd')).toBe(false);
    expect(needsCurrencyConversion(series, 'USD')).toBe(true);

    const converted = convertBudgetTrackingSeries(sameCurrency, 'USD', {});
    expect(converted?.projects[0]).toMatchObject({ currency: 'USD', budget: 75, spent: 30 });
    expect(converted?.kpis.total_budget).toBe(75);
  });

  it('counts small overspends before rounding display amounts', () => {
    const slightlyOverBudget: BudgetTrackingSeriesResponse = {
      ...series,
      projects: [
        {
          ...series.projects[0],
          budget: 10,
          spent: 10.004,
        },
      ],
      kpis: {
        ...series.kpis,
        total_budget: 10,
        spent: 10.004,
        remaining: -0.004,
        over_budget_count: 1,
      },
    };

    const converted = convertBudgetTrackingSeries(slightlyOverBudget, 'USD', {});

    expect(converted?.projects[0]).toMatchObject({ budget: 10, spent: 10 });
    expect(converted?.kpis.over_budget_count).toBe(1);
  });

  it('exports converted amounts and the organization currency safely', () => {
    const converted = convertBudgetTrackingSeries(series, 'CAD', { USD: 0.75 });
    expect(converted).not.toBeNull();
    if (!converted) return;
    converted.projects[0].project_name = '=2+2';

    const csv = buildBudgetTrackingCurrencyCsv(converted, 'CAD');
    expect(csv).toContain('"Currency"');
    expect(csv).toContain('"\'=2+2","","CAD"');
    expect(csv).toContain('"CAD",100,40,60,40,"ok"');
  });
});
