import { describe, expect, it } from 'vitest';
import { computeBudgetTotals } from './budget-tracking-totals';
import type { BudgetTrackingRow } from '@/types/reporting/analytics-budget-tracking.types';

const row = (currency: string, budget: number, spent: number): BudgetTrackingRow => ({
  project_id: `${currency}-${budget}`,
  project_name: currency,
  color_code: '#000',
  client_name: null,
  currency,
  budget,
  spent,
  remaining: budget - spent,
  burn_pct: 0,
  alert: 'ok',
  has_budget: true,
});

const server = (budget: number, spent: number) => ({
  total_budget: budget,
  spent,
  remaining: budget - spent,
  over_budget_count: 1,
  utilization_pct: 0,
});

describe('computeBudgetTotals', () => {
  const mixed = [row('USD', 100, 50), row('EUR', 200, 100)];

  it('converts mixed currencies to base when rates are ready', () => {
    const t = computeBudgetTotals(mixed, server(300, 150), 'USD', { EUR: 0.5 }, 'ready');
    expect(t.mode).toBe('single');
    if (t.mode !== 'single') return;
    expect(t.currency).toBe('USD');
    expect(t.kpis.total_budget).toBe(500);
    expect(t.kpis.spent).toBe(250);
    expect(t.missingCurrencies).toEqual([]);
  });

  it('excludes projects with a missing rate and reports them', () => {
    const t = computeBudgetTotals(mixed, server(300, 150), 'USD', { GBP: 0.8 }, 'ready');
    if (t.mode !== 'single') throw new Error('expected single');
    expect(t.kpis.total_budget).toBe(100);
    expect(t.missingCurrencies).toEqual(['EUR']);
  });

  it('shows per-currency totals, not a mixed sum, when the rates request failed', () => {
    const t = computeBudgetTotals(mixed, server(300, 150), 'USD', null, 'failed');
    expect(t.mode).toBe('per-currency');
    if (t.mode !== 'per-currency') return;
    expect(t.byCurrency).toEqual([
      { currency: 'EUR', total_budget: 200, spent: 100, remaining: 100 },
      { currency: 'USD', total_budget: 100, spent: 50, remaining: 50 },
    ]);
  });

  it('shows per-currency totals while rates are loading', () => {
    expect(computeBudgetTotals(mixed, server(300, 150), 'USD', null, 'loading').mode).toBe(
      'per-currency'
    );
  });

  it('uses the server total when all projects share one currency and rates failed', () => {
    const t = computeBudgetTotals([row('EUR', 100, 10), row('EUR', 50, 5)], server(150, 15), 'USD', null, 'failed');
    if (t.mode !== 'single') throw new Error('expected single');
    expect(t.currency).toBe('EUR');
    expect(t.kpis.total_budget).toBe(150);
  });
});
