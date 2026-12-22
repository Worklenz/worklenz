/**
 * Turns seconds from the API into hours for display: whole hours as "40", otherwise up to two
 * decimals without a trailing zero ("37.5", "7.25"). The one shared formatter for every timesheet number.
 */
export function formatHours(seconds: number): string {
  const hours = Math.round((seconds / 3600) * 100) / 100;
  const normalised = Object.is(hours, -0) ? 0 : hours;
  return Number.isInteger(normalised) ? String(normalised) : normalised.toFixed(2).replace(/0$/, '');
}
