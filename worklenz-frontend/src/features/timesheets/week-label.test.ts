import { describe, expect, it } from 'vitest';
import { formatWeekLabel } from './week-label';

describe('formatWeekLabel', () => {
  it('shows a Saturday to Friday week with the year once', () => {
    expect(formatWeekLabel('2026-12-12', '2026-12-18')).toBe('Sat 12 Dec – Fri 18 Dec 2026');
  });

  it('shows both years when the week spans the new year', () => {
    expect(formatWeekLabel('2026-12-26', '2027-01-01')).toBe('Sat 26 Dec 2026 – Fri 1 Jan 2027');
  });

  it('does not depend on the browser timezone', () => {
    expect(formatWeekLabel('2026-03-28', '2026-04-03')).toBe('Sat 28 Mar – Fri 3 Apr 2026');
  });
});
