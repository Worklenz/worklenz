import { describe, expect, it } from 'vitest';
import { timeOffLengthInDays } from './timeOffLength';

const calendar = {
  from: '2026-12-01',
  to: '2027-01-31',
  workingDays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  holidays: ['2026-12-25'],
};

// 2026-12-21 is a Monday.
describe('timeOffLengthInDays', () => {
  it('skips weekends and holidays', () => {
    expect(timeOffLengthInDays('2026-12-21', '2026-12-27', calendar)).toBe(4); // Mon-Fri minus the 25th
    expect(timeOffLengthInDays('2026-12-19', '2026-12-20', calendar)).toBe(0); // a weekend
  });

  it('counts one day', () => {
    expect(timeOffLengthInDays('2026-12-22', '2026-12-22', calendar)).toBe(1);
  });

  it('counts every calendar day when the calendar is unknown for those dates', () => {
    expect(timeOffLengthInDays('2026-12-21', '2026-12-27', null)).toBe(7);
    expect(timeOffLengthInDays('2026-11-25', '2026-12-02', calendar)).toBe(8);
  });

  it('is zero for a backwards range', () => {
    expect(timeOffLengthInDays('2026-12-23', '2026-12-21', calendar)).toBe(0);
  });
});
