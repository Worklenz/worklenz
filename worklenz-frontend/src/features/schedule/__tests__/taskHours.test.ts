import { describe, expect, it } from 'vitest';
import { createWorkingCalendar } from '@/utils/task-hours';
import { calendarRangeFor, dayDiff, expandTaskDays, toTaskHoursInput } from '../taskHours';

const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
const cal = (holidays: string[] = []) => createWorkingCalendar({ workingDays: weekdays, holidays });

// 2026-12-21 is a Monday.
const task = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  start_date: '2026-12-21T00:00:00.000Z',
  end_date: '2026-12-24T00:00:00.000Z',
  total_minutes: 480,
  assignees: [{ id: 'A' }, { id: 'B' }],
  ...over,
});

describe('expandTaskDays', () => {
  it('splits the estimate over the working days, then between assignees', () => {
    const days = expandTaskDays(task(), 'A', cal(), 8);
    expect(days.map(d => [d.day, d.hours])).toEqual([
      ['2026-12-21', 1],
      ['2026-12-22', 1],
      ['2026-12-23', 1],
      ['2026-12-24', 1],
    ]);
    expect(days.every(d => d.estimated && d.rangeStart === '2026-12-21' && d.rangeEnd === '2026-12-24')).toBe(true);
  });

  it('leaves holidays out of the split', () => {
    const days = expandTaskDays(task({ assignees: [{ id: 'A' }] }), 'A', cal(['2026-12-23']), 8);
    expect(days.map(d => d.day)).toEqual(['2026-12-21', '2026-12-22', '2026-12-24']);
    expect(days.reduce((s, d) => s + d.hours, 0)).toBeCloseTo(8, 1);
  });

  it('uses the default estimate, flagged, when the task has none', () => {
    const days = expandTaskDays(task({ total_minutes: null, assignees: [{ id: 'A' }] }), 'A', cal(), 4);
    expect(days.every(d => !d.estimated)).toBe(true);
    expect(days.reduce((s, d) => s + d.hours, 0)).toBeCloseTo(4, 1);
  });

  it('keeps a zero-hour task visible on its first working day', () => {
    const days = expandTaskDays(task({ total_minutes: 0, assignees: [{ id: 'A' }] }), 'A', cal(), 8);
    expect(days).toEqual([
      { day: '2026-12-21', hours: 0, estimated: true, rangeStart: '2026-12-21', rangeEnd: '2026-12-24' },
    ]);
  });

  it('returns nothing for a member who is not assigned, or a task without dates', () => {
    expect(expandTaskDays(task({ total_minutes: 0 }), 'Z', cal(), 8)).toEqual([]);
    expect(expandTaskDays(task({ start_date: null, end_date: null }), 'A', cal(), 8)).toEqual([]);
  });
});

describe('toTaskHoursInput', () => {
  it('takes the overrides, trims dates to days, and passes resolution data through', () => {
    const input = toTaskHoursInput(
      task({ leave_day_only_assignee_ids: ['B'] }),
      { start: '2026-12-22T00:00:00Z', end: null },
      60
    );
    expect(input).toMatchObject({
      taskId: 't1',
      startDate: '2026-12-22',
      endDate: null,
      totalMinutes: 60,
      assigneeIds: ['A', 'B'],
      leaveDayOnlyAssigneeIds: ['B'],
    });
  });
});

describe('calendarRangeFor', () => {
  it('rounds out to whole years and ignores bad dates', () => {
    expect(calendarRangeFor([task(), task({ start_date: '2027-03-01', end_date: 'garbage' })])).toEqual({
      startDate: '2026-01-01',
      endDate: '2027-12-31',
    });
    expect(calendarRangeFor([])).toBeNull();
  });

  it('caps the span so one stray year cannot ask for an endless range', () => {
    const r = calendarRangeFor([task({ start_date: '2000-01-01' }), task({ end_date: '2099-01-01' })]);
    expect(r).toEqual({ startDate: '2000-01-01', endDate: '2009-12-31' });
  });
});

describe('dayDiff', () => {
  it('counts calendar days, across month ends and backwards', () => {
    expect(dayDiff('2026-12-30', '2027-01-02')).toBe(3);
    expect(dayDiff('2026-12-24', '2026-12-21')).toBe(-3);
  });
});
