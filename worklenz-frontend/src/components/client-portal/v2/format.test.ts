import { describe, expect, it } from 'vitest';
import { formatPortalDate } from './format';

// Run with TZ=America/Los_Angeles to see the first test fail without the calendar-day handling.
describe('formatPortalDate', () => {
  it('keeps a date without a time on its own day in every time zone', () => {
    expect(formatPortalDate('2026-12-01', 'en')).toBe('Dec 1, 2026');
  });

  it('converts a timestamp to local time', () => {
    const localEvening = new Date(2026, 10, 30, 23, 30).toISOString();
    expect(formatPortalDate(localEvening, 'en')).toBe('Nov 30, 2026');
  });

  it('returns null for a missing or invalid date', () => {
    expect(formatPortalDate(null)).toBeNull();
    expect(formatPortalDate('not a date')).toBeNull();
  });
});
