/**
 * Turns seconds from the API into hours for display: whole hours as "40", otherwise up to two
 * decimals without a trailing zero ("37.5", "7.25"). The one shared formatter for every timesheet number.
 */
export function formatHours(seconds: number): string {
  const hours = Math.round((seconds / 3600) * 100) / 100;
  const normalised = Object.is(hours, -0) ? 0 : hours;
  return Number.isInteger(normalised) ? String(normalised) : normalised.toFixed(2).replace(/0$/, '');
}

const SECONDS_PER_MINUTE = 60;

/** Hours typed in a cell to whole-minute seconds, the unit every timesheet API uses. */
export function hoursToSeconds(hours: number): number {
  return Math.round(hours * 60) * SECONDS_PER_MINUTE;
}
