// tasks.start_date/end_date are plain DATE columns (no time-of-day). Sending
// Date.toISOString() (always UTC) truncates to that UTC instant's calendar date on the
// way in — for any positive-UTC-offset timezone (e.g. Colombo, +5:30), local midnight is
// still the *previous* day in UTC, silently shifting a task's start back by a day. Format
// from local Y/M/D components instead to avoid any timezone conversion.
export const formatDateLocal = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// A stored calendar day: "2026-01-07", or that day at exactly UTC midnight, which is what the
// server returns for a date saved without a time.
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.0+)?(?:Z|\+00(?::?00)?))?$/;

/**
 * Parses a task date from the roadmap API. `new Date('2026-01-07')` is UTC midnight, which shows
 * as January 6 west of UTC, so a calendar day is read as that day in local time. Values with a
 * time of day are instants and are left alone.
 */
export const parseRoadmapDate = (value: string): Date => {
  const match = CALENDAR_DAY.exec(value);
  return match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(value);
};
