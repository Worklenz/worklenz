import dayjs from 'dayjs';

const parse = (day: string) => dayjs(`${day}T00:00:00`);

/**
 * "Sat 12 Dec – Fri 18 Dec 2026". Days are plain YYYY-MM-DD strings from the API; they are parsed as
 * local calendar dates, never as instants, so the label cannot shift with the browser timezone.
 * The year shows once at the end, or on both sides when the week spans two years.
 */
export function formatWeekLabel(weekStart: string, weekEnd: string): string {
  const start = parse(weekStart);
  const end = parse(weekEnd);
  const startText = start.format('ddd D MMM');
  const endText = end.format('ddd D MMM YYYY');
  return start.year() === end.year() ? `${startText} – ${endText}` : `${start.format('ddd D MMM YYYY')} – ${endText}`;
}
