import { describe, expect, it } from 'vitest';
import {
  computeBudgetTotals,
  isRemainingNegative,
  moneyLines,
  overBudgetCurrencies,
} from './budget-tracking-totals';
import type { BudgetTrackingRow } from '@/types/reporting/analytics-budget-tracking.types';

const row = (currency: string, budget: number, spent: number, has_budget = true): BudgetTrackingRow => ({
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
  has_budget,
});

const server = (budget: number, spent: number) => ({
  total_budget: budget,
  spent,
  remaining: budget - spent,
  over_budget_count: 1,
  utilization_pct: 0,
});

describe('computeBudgetTotals', () => {
  it('is single mode for a series converted to one currency', () => {
    const t = computeBudgetTotals([row('USD', 100, 50), row('USD', 400, 200)], server(500, 250), 'USD');
    expect(t.mode).toBe('single');
    if (t.mode !== 'single') return;
    expect(t.currency).toBe('USD');
    expect(t.kpis.total_budget).toBe(500);
  });

  it('uses the shared currency, not the base, when the unconverted series has one currency', () => {
    const t = computeBudgetTotals([row('EUR', 100, 10), row('EUR', 50, 5)], server(150, 15), 'USD');
    if (t.mode !== 'single') throw new Error('expected single');
    expect(t.currency).toBe('EUR');
  });

  it('ignores unbudgeted projects when deciding the mode', () => {
    const t = computeBudgetTotals([row('EUR', 100, 10), row('GBP', 0, 5, false)], server(100, 10), 'USD');
    expect(t.mode).toBe('single');
  });

  it('lists per-currency totals for mixed currencies, never a mixed sum', () => {
    const t = computeBudgetTotals([row('USD', 100, 50), row('EUR', 200, 100)], server(300, 150), 'USD');
    expect(t.mode).toBe('per-currency');
    if (t.mode !== 'per-currency') return;
    expect(t.byCurrency).toEqual([
      { currency: 'EUR', total_budget: 200, spent: 100, remaining: 100, utilization_pct: 50 },
      { currency: 'USD', total_budget: 100, spent: 50, remaining: 50, utilization_pct: 50 },
    ]);
    expect(moneyLines(t, 'total_budget')).toEqual(['EUR 200', 'USD 100']);
  });

  it('judges over budget per currency, not from the mixed server total', () => {
    // Server total: 300 budget, 290 spent (looks fine), but EUR is over budget on its own.
    const mixed = [row('USD', 200, 50), row('EUR', 100, 240)];
    const t = computeBudgetTotals(mixed, server(300, 290), 'USD');
    expect(isRemainingNegative(t)).toBe(true);
    expect(overBudgetCurrencies(t)).toEqual(['EUR']);
  });

  it('does not mark a currency over budget because of float noise', () => {
    const rows = [row('EUR', 0.3, 0.1), row('EUR', 0, 0.2), row('USD', 100, 50)];
    const t = computeBudgetTotals(rows, server(100.3, 50.3), 'USD');
    expect(overBudgetCurrencies(t)).toEqual([]);
    expect(isRemainingNegative(t)).toBe(false);
  });

  it('is not over budget when every currency has budget left, even if the server total is negative', () => {
    const t = computeBudgetTotals([row('USD', 100, 50), row('EUR', 200, 100)], server(300, 350), 'USD');
    expect(isRemainingNegative(t)).toBe(false);
  });
});
