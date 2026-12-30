import type { BudgetTrackingSeriesResponse } from '@/types/reporting/analytics-budget-tracking.types';

export const round2 = (value: number): number => Math.round(value * 100) / 100;

/** True when at least one project uses a currency other than the base currency. */
export const needsCurrencyConversion = (
  series: BudgetTrackingSeriesResponse,
  baseCurrency: string
): boolean => {
  const currency = baseCurrency.toUpperCase();
  return series.projects.some(project => (project.currency || 'USD').toUpperCase() !== currency);
};

export const convertBudgetTrackingSeries = (
  series: BudgetTrackingSeriesResponse,
  baseCurrency: string,
  rates: Record<string, number>
): BudgetTrackingSeriesResponse | null => {
  const currency = baseCurrency.toUpperCase();
  const convert = (amount: number, fromCurrency: string): number | null => {
    const from = (fromCurrency || 'USD').toUpperCase();
    if (from === currency) return amount;
    const rate = rates[from];
    if (!Number.isFinite(rate) || rate <= 0) return null;
    return amount / rate;
  };

  const projects = [];
  let overBudgetCount = 0;
  for (const project of series.projects) {
    const budget = convert(project.budget, project.currency);
    const spent = convert(project.spent, project.currency);
    if (budget === null || spent === null) return null;

    if (project.has_budget && spent > budget) overBudgetCount += 1;

    const roundedBudget = round2(budget);
    const roundedSpent = round2(spent);
    projects.push({
      ...project,
      currency,
      budget: roundedBudget,
      spent: roundedSpent,
      remaining: round2(roundedBudget - roundedSpent),
    });
  }

  const budgetedProjects = projects.filter(project => project.has_budget);
  const totalBudget = round2(
    budgetedProjects.reduce((total, project) => total + project.budget, 0)
  );
  const spent = round2(
    budgetedProjects.reduce((total, project) => total + project.spent, 0)
  );
  const remaining = round2(totalBudget - spent);

  return {
    ...series,
    projects,
    kpis: {
      total_budget: totalBudget,
      spent,
      remaining,
      over_budget_count: overBudgetCount,
      utilization_pct: totalBudget > 0 ? Math.round((spent / totalBudget) * 100) : 0,
    },
  };
};

/** One group per currency (sorted), so amounts in different currencies never share an axis. */
export const groupByCurrency = <T extends { currency?: string | null }>(
  rows: T[]
): Array<{ currency: string; rows: T[] }> => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const currency = (row.currency || 'USD').toUpperCase();
    const group = groups.get(currency);
    if (group) group.push(row);
    else groups.set(currency, [row]);
  }
  return Array.from(groups.keys())
    .sort()
    .map(currency => ({ currency, rows: groups.get(currency)! }));
};

const csvText = (value: string): string => {
  const safeValue = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safeValue.replace(/"/g, '""')}"`;
};

export const buildBudgetTrackingCurrencyCsv = (
  series: BudgetTrackingSeriesResponse,
  baseCurrency: string
): string => {
  const header = [
    'Project',
    'Client',
    'Currency',
    'Budget',
    'Spent',
    'Remaining',
    'Burn %',
    'Alert',
  ].map(csvText);
  const lines = [header.join(',')];

  for (const project of series.projects) {
    lines.push(
      [
        csvText(project.project_name),
        csvText(project.client_name || ''),
        csvText((project.currency || baseCurrency).toUpperCase()),
        String(project.budget),
        String(project.spent),
        String(project.remaining),
        String(project.burn_pct),
        csvText(project.alert),
      ].join(',')
    );
  }

  return lines.join('\n');
};
