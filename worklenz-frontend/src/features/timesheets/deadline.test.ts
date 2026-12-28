import { describe, expect, it } from 'vitest';
import { toApprovalOffset, toDayAndTime, toOffset, weekdayOf } from './deadline';

describe('deadline offsets', () => {
  it('reads the defaults: 23:59 on the last day, and on the third day after', () => {
    expect(toDayAndTime(-1)).toEqual({ day: 0, time: '23:59' });
    expect(toDayAndTime(4319)).toEqual({ day: 3, time: '23:59' });
  });

  it('writes them back', () => {
    expect(toOffset(0, '23:59')).toBe(-1);
    expect(toOffset(3, '23:59')).toBe(4319);
    expect(toOffset(0, '00:00')).toBe(-1440);
  });

  it('puts an approval time before submission into the following week', () => {
    expect(toApprovalOffset(0, '10:00', -1)).toBe(-840 + 10080);
    expect(toApprovalOffset(0, '23:59', -1)).toBe(-1);
  });

  it("names the weekday from the week's start", () => {
    expect(weekdayOf(0, 1)).toBe(0); // Monday start: the week ends on Sunday
    expect(weekdayOf(1, 6)).toBe(6); // Saturday start: the day after Friday
  });
});
