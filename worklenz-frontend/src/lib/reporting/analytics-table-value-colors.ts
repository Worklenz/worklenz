/** Matches on-page table value colors for analytics PDF exports. */

export const ANALYTICS_VALUE_COLORS = {
  danger: '#e5484d',
  success: '#2b9a66',
  warning: '#b87a0c',
  secondary: '#7c8392',
} as const;

export function varianceDaysColor(days: number): string {
  if (days > 0) return ANALYTICS_VALUE_COLORS.danger;
  if (days < 0) return ANALYTICS_VALUE_COLORS.success;
  return ANALYTICS_VALUE_COLORS.secondary;
}

/** Page-style variance label, e.g. "+3 days", "-1.5 days", "0 days". */
export function formatVarianceDaysLabel(days: number): string {
  const signed = days > 0 ? `+${days}` : String(days);
  return `${signed} days`;
}

/** Overdue count: red when any overdue, muted zero. */
export function overdueCountColor(count: number): string {
  return count > 0
    ? ANALYTICS_VALUE_COLORS.danger
    : ANALYTICS_VALUE_COLORS.secondary;
}

/** Only a value that needs attention gets a color, the rest stays in the normal text color. */
export function utilizationPctColor(pct: number): string | null {
  return pct > 100 ? ANALYTICS_VALUE_COLORS.danger : null;
}

export function utilizationStatusColor(status: string): string | null {
  if (status === 'over') return ANALYTICS_VALUE_COLORS.danger;
  if (status === 'optimal') return ANALYTICS_VALUE_COLORS.success;
  if (status === 'under') return ANALYTICS_VALUE_COLORS.warning;
  return null;
}

export function budgetBurnPctColor(pct: number): string | null {
  if (pct > 85) return ANALYTICS_VALUE_COLORS.danger;
  if (pct > 65) return ANALYTICS_VALUE_COLORS.warning;
  return null;
}

export function budgetRemainingColor(remaining: number): string | null {
  return remaining < 0 ? ANALYTICS_VALUE_COLORS.danger : null;
}

export function budgetSpentColor(burnPct: number): string | null {
  return burnPct > 85 ? ANALYTICS_VALUE_COLORS.danger : null;
}

export function budgetAlertColor(alert: string): string | null {
  if (alert === 'high') return ANALYTICS_VALUE_COLORS.danger;
  if (alert === 'watch') return ANALYTICS_VALUE_COLORS.warning;
  if (alert === 'ok') return ANALYTICS_VALUE_COLORS.success;
  return null;
}
