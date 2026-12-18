// Dependency-free on purpose (no React, no store), so it can be loaded and tested on its own,
// including in a plain Node process under a different time zone.

const CALENDAR_DAY = /^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/;

/**
 * A project date is a calendar day. "2026-03-10" (or "2026-03-10T00:00:00.000Z") -> "2026-03-10".
 * null / undefined / blank -> null, meaning the date was cleared.
 * Anything else -> undefined, meaning "not a date we understand: leave the store alone".
 * The string is kept as is, never turned into a Date here: the Roadmap's parseProjectDate() builds
 * a local-time Date from those digits, so no time zone can move the marker to the next day.
 */
export const normalizeProjectDate = (value: unknown): string | null | undefined => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = CALENDAR_DAY.exec(trimmed);
  return match ? match[1] : undefined;
};
