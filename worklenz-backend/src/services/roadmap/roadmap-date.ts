const ROADMAP_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse a valid four-digit YYYY-MM-DD calendar date as UTC midnight. */
export const parseRoadmapCalendarDate = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const match = ROADMAP_DATE_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date.getTime();
};
