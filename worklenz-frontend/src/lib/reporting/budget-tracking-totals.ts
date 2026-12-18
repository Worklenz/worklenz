import type {
  BudgetTrackingKpis,
  BudgetTrackingRow,
} from '@/types/reporting/analytics-budget-tracking.types';

export type RatesStatus = 'loading' | 'ready' | 'failed';

export interface CurrencyTotal {
  currency: string;
  total_budget: number;
  spent: number;
  remaining: number;
}

export type BudgetTotals =
  /** Single figure: converted to the base currency, or the server total when all projects share one currency. */
  | { mode: 'single'; kpis: BudgetTrackingKpis; currency: string; missingCurrencies: string[] }
  /** Mixed currencies without usable rates: never summed across currencies. */
  | {
      mode: 'per-currency';
      kpis: BudgetTrackingKpis;
      byCurrency: CurrencyTotal[];
      missingCurrencies: string[];
    };

const cur = (c?: string | null) => (c || 'USD').toUpperCase();

/**
 * Totals for the KPI tiles / PDF. Rates: 1 base = rates[X] of X, so X → base is amount / rates[X].
 * Mixed currencies are never added together: without rates the totals are listed per currency.
 */
export function computeBudgetTotals(
  projects: BudgetTrackingRow[],
  serverKpis: BudgetTrackingKpis,
  baseCurrency: string,
  rates: Record<string, number> | null,
  ratesStatus: RatesStatus
): BudgetTotals {
  const base = cur(baseCurrency);
  const budgeted = projects.filter(p => p.has_budget);
  const currencies = Array.from(new Set(budgeted.map(p => cur(p.currency)))).sort();

  if (ratesStatus === 'ready' && rates) {
    const missing = new Set<string>();
    let budget = 0;
    let spent = 0;
    for (const p of budgeted) {
      const from = cur(p.currency);
      let factor = 1;
      if (from !== base) {
        const rate = rates[from];
        if (!rate) {
          missing.add(from);
          continue;
        }
        factor = 1 / rate;
      }
      budget += p.budget * factor;
      spent += p.spent * factor;
    }
    return {
      mode: 'single',
      currency: base,
      missingCurrencies: Array.from(missing).sort(),
      kpis: {
        total_budget: budget,
        spent,
        remaining: budget - spent,
        over_budget_count: serverKpis.over_budget_count,
        utilization_pct: budget > 0 ? Math.round((spent / budget) * 100) : 0,
      },
    };
  }

  // Rates unavailable (loading or failed): the server total is only valid for one currency.
  if (currencies.length <= 1) {
    return {
      mode: 'single',
      kpis: serverKpis,
      currency: currencies[0] ?? cur(projects[0]?.currency),
      missingCurrencies: [],
    };
  }

  const byCurrency = currencies.map(currency => {
    const rows = budgeted.filter(p => cur(p.currency) === currency);
    const total_budget = rows.reduce((s, p) => s + p.budget, 0);
    const spent = rows.reduce((s, p) => s + p.spent, 0);
    return { currency, total_budget, spent, remaining: total_budget - spent };
  });
  return { mode: 'per-currency', kpis: serverKpis, byCurrency, missingCurrencies: [] };
}

const fmt = (value: number) =>
  new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(
    value
  );

export const formatMoney = (value: number, currency = 'USD'): string =>
  `${currency.toUpperCase()} ${fmt(value)}`;

/** One display line per currency, e.g. ["EUR 100", "USD 200"]. */
export const perCurrencyLines = (
  totals: CurrencyTotal[],
  field: 'total_budget' | 'spent' | 'remaining'
): string[] => totals.map(t => formatMoney(t[field], t.currency));
