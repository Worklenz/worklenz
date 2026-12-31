import type {
  BudgetTrackingKpis,
  BudgetTrackingRow,
} from '@/types/reporting/analytics-budget-tracking.types';
import { round2 } from './budget-tracking-currency';

export interface CurrencyTotal {
  currency: string;
  total_budget: number;
  spent: number;
  remaining: number;
  utilization_pct: number;
}

export type BudgetTotals =
  /** One currency: the (possibly converted) KPIs are valid as they are. */
  | { mode: 'single'; kpis: BudgetTrackingKpis; currency: string }
  /**
   * Mixed currencies that were not converted. `kpis` only carries the currency-free
   * over_budget_count; its money fields add different currencies together and must not
   * be shown. Use `byCurrency` instead.
   */
  | { mode: 'per-currency'; kpis: BudgetTrackingKpis; byCurrency: CurrencyTotal[] };

const cur = (c?: string | null) => (c || 'USD').toUpperCase();

/**
 * Totals for the KPI tiles / PDF. Pass the series that is actually displayed: the series
 * converted to the base currency (one currency, so `single`), or the unconverted series when
 * exchange rates are unavailable (mixed currencies, so `per-currency`; never summed).
 */
export function computeBudgetTotals(
  projects: BudgetTrackingRow[],
  kpis: BudgetTrackingKpis,
  fallbackCurrency: string
): BudgetTotals {
  const budgeted = projects.filter(p => p.has_budget);
  const currencies = Array.from(new Set(budgeted.map(p => cur(p.currency)))).sort();

  if (currencies.length <= 1) {
    return { mode: 'single', kpis, currency: currencies[0] ?? cur(fallbackCurrency) };
  }

  const byCurrency = currencies.map(currency => {
    const rows = budgeted.filter(p => cur(p.currency) === currency);
    // Round to cents: float noise (0.3 - (0.1 + 0.2)) must not read as over budget.
    const total_budget = round2(rows.reduce((s, p) => s + p.budget, 0));
    const spent = round2(rows.reduce((s, p) => s + p.spent, 0));
    return {
      currency,
      total_budget,
      spent,
      remaining: round2(total_budget - spent),
      utilization_pct: total_budget > 0 ? Math.round((spent / total_budget) * 100) : 0,
    };
  });
  return { mode: 'per-currency', kpis, byCurrency };
}

/** Currencies whose own total is over budget (empty in single mode: use kpis.remaining). */
export const overBudgetCurrencies = (totals: BudgetTotals): string[] =>
  totals.mode === 'per-currency'
    ? totals.byCurrency.filter(c => c.remaining < 0).map(c => c.currency)
    : [];

/** True when the remaining budget is negative, judged per currency in per-currency mode. */
export const isRemainingNegative = (totals: BudgetTotals): boolean =>
  totals.mode === 'per-currency' ? overBudgetCurrencies(totals).length > 0 : totals.kpis.remaining < 0;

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

/** Display lines for a money field in either mode. */
export const moneyLines = (
  totals: BudgetTotals,
  field: 'total_budget' | 'spent' | 'remaining'
): string[] =>
  totals.mode === 'single'
    ? [formatMoney(totals.kpis[field], totals.currency)]
    : perCurrencyLines(totals.byCurrency, field);
