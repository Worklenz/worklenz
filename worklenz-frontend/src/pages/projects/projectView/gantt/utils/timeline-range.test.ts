import { describe, expect, it } from 'vitest';
import type { GanttPhase, GanttTask, GanttViewMode } from '../types/gantt-types';
import {
  computeTimelineRange,
  extendRangeInDirection,
  extendRangeToInclude,
  scrollShiftForStartChange,
} from './timeline-range';

const TODAY = new Date(2026, 11, 15); // Tue 15 Dec 2026
const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const task = (id: string, start: Date | null, end: Date | null, extra: Partial<GanttTask> = {}) =>
  ({ id, name: id, start_date: start, end_date: end, progress: 0, ...extra }) as GanttTask;
const fmt = (x: Date) =>
  `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const range = (r: { start: Date; end: Date }) => [fmt(r.start), fmt(r.end)];

const NOV = [task('a', d(2026, 11, 1), d(2026, 11, 14))];
const run = (viewMode: GanttViewMode, over: Record<string, unknown> = {}) =>
  computeTimelineRange({ tasks: NOV, viewMode, today: TODAY, ...over });

describe('computeTimelineRange - 1 to 14 Nov 2026', () => {
  it('day: 25 Oct - 21 Nov', () => {
    expect(range(run('day'))).toEqual(['2026-10-25', '2026-11-21']);
  });
  it('week: 2 weeks margin, aligned to Monday weeks', () => {
    expect(range(run('week'))).toEqual(['2026-10-12', '2026-11-29']);
  });
  it('month: 1 month margin, whole months', () => {
    expect(range(run('month'))).toEqual(['2026-10-01', '2026-12-31']);
  });
  it('quarter: 1 quarter margin, whole quarters', () => {
    expect(range(run('quarter'))).toEqual(['2026-07-01', '2027-03-31']);
  });
  it('year: 1 quarter margin, whole years', () => {
    expect(range(run('year'))).toEqual(['2026-01-01', '2027-12-31']);
  });
});

describe('computeTimelineRange - sources', () => {
  it('uses only project dates when there are no tasks', () => {
    const r = computeTimelineRange({
      tasks: [],
      projectStart: d(2026, 11, 1),
      projectEnd: d(2026, 11, 14),
      viewMode: 'day',
      today: TODAY,
    });
    expect(range(r)).toEqual(['2026-10-25', '2026-11-21']);
  });

  it('uses only task dates when the project has none (including subtasks)', () => {
    const tasks = [task('p', null, null, { children: [task('s', d(2026, 11, 3), d(2026, 11, 9)), task('t', d(2026, 11, 12), d(2026, 11, 20))] })];
    expect(range(computeTimelineRange({ tasks, viewMode: 'day', today: TODAY }))).toEqual(['2026-10-27', '2026-11-27']);
  });

  it('tasks outside the project dates widen the range on both sides', () => {
    const r = computeTimelineRange({
      tasks: [task('a', d(2026, 10, 1), d(2026, 10, 5)), task('b', d(2026, 12, 20), d(2026, 12, 24))],
      projectStart: d(2026, 11, 1),
      projectEnd: d(2026, 11, 14),
      viewMode: 'day',
      today: TODAY,
    });
    expect(range(r)).toEqual(['2026-09-24', '2026-12-31']);
  });

  it('project dates outside the tasks widen the range', () => {
    const r = computeTimelineRange({
      tasks: NOV,
      projectStart: d(2026, 9, 1),
      projectEnd: d(2027, 1, 31),
      viewMode: 'day',
      today: TODAY,
    });
    expect(range(r)).toEqual(['2026-08-25', '2027-02-07']);
  });

  it('includes phase dates; phases without dates add nothing', () => {
    const phases = [
      { id: 'p1', start_date: d(2026, 12, 1), end_date: d(2026, 12, 10) },
      { id: 'p2', start_date: null, end_date: null },
    ] as unknown as GanttPhase[];
    const r = computeTimelineRange({ tasks: NOV, phases, viewMode: 'day', today: TODAY });
    expect(range(r)).toEqual(['2026-10-25', '2026-12-17']);
  });

  it('no dates at all: today - 1 week to today + 3 weeks', () => {
    const r = computeTimelineRange({ tasks: [], viewMode: 'day', today: TODAY });
    expect(range(r)).toEqual(['2026-12-08', '2027-01-05']);
  });

  it('unscheduled tasks are ignored', () => {
    const tasks = [...NOV, task('u1', null, null), task('u2', null, null, { children: [task('u3', null, null)] })];
    expect(range(computeTimelineRange({ tasks, viewMode: 'day', today: TODAY }))).toEqual(['2026-10-25', '2026-11-21']);
  });

  it('only-unscheduled tasks behave like no dates', () => {
    const r = computeTimelineRange({ tasks: [task('u', null, null)], viewMode: 'day', today: TODAY });
    expect(range(r)).toEqual(['2026-12-08', '2027-01-05']);
  });
});

describe('computeTimelineRange - alignment', () => {
  it('week zoom starts on the week start day (Monday by default) and ends the day before the next', () => {
    const r = run('week');
    expect(r.start.getDay()).toBe(1);
    expect(r.end.getDay()).toBe(0);
  });
  it('week zoom honours another week start day', () => {
    const r = run('week', { weekStartDay: 0 });
    expect(r.start.getDay()).toBe(0);
    expect(r.end.getDay()).toBe(6);
    expect(range(r)).toEqual(['2026-10-18', '2026-11-28']);
  });
  it('month zoom starts on the 1st and ends on a month end', () => {
    const r = run('month');
    expect(r.start.getDate()).toBe(1);
    expect(new Date(r.end.getFullYear(), r.end.getMonth(), r.end.getDate() + 1).getDate()).toBe(1);
  });
});

describe('computeTimelineRange - minimum width', () => {
  it('day zoom extends the end until the range fills the panel (40px/day)', () => {
    const r = run('day', { minWidthPx: 1800 });
    expect(fmt(r.start)).toBe('2026-10-25');
    const days = Math.round((r.end.getTime() - r.start.getTime()) / 86400000);
    expect(days * 40).toBeGreaterThanOrEqual(1800 - 40);
    expect((days + 1) * 40).toBeGreaterThanOrEqual(1800);
  });
  it('week zoom extends and stays week aligned', () => {
    const r = run('week', { minWidthPx: 3000 });
    expect(r.end.getDay()).toBe(0);
    const days = Math.round((r.end.getTime() - r.start.getTime()) / 86400000) + 1;
    expect(days * 34).toBeGreaterThanOrEqual(3000);
  });
  it('does not shrink a range that is already wide enough', () => {
    expect(range(run('day', { minWidthPx: 400 }))).toEqual(['2026-10-25', '2026-11-21']);
  });
});

describe('computeTimelineRange - performance & memo', () => {
  it('handles 1,000 tasks quickly', () => {
    const tasks = Array.from({ length: 1000 }, (_, i) =>
      task(`t${i}`, d(2026, 1, 1 + (i % 28)), d(2026, 6, 1 + (i % 28)), {
        children: [task(`s${i}`, d(2026, 2, 1), d(2026, 3, 1))],
      })
    );
    const t0 = performance.now();
    const r = computeTimelineRange({ tasks, viewMode: 'day', today: TODAY });
    expect(performance.now() - t0).toBeLessThan(50);
    expect(range(r)).toEqual(['2025-12-25', '2026-07-05']);
  });
  it('returns the same object for identical inputs', () => {
    const input = { tasks: NOV, viewMode: 'day' as const, today: TODAY };
    expect(computeTimelineRange(input)).toBe(computeTimelineRange({ ...input }));
  });
});

describe('range extension helpers', () => {
  const base = { start: d(2026, 10, 25), end: new Date(2026, 10, 21, 23, 59, 59, 999) };

  it('extends one margin toward the start / end (drag past the edge)', () => {
    expect(fmt(extendRangeInDirection(base, 'start', 'day').start)).toBe('2026-10-18');
    expect(fmt(extendRangeInDirection(base, 'end', 'day').end)).toBe('2026-11-29');
    expect(extendRangeInDirection(base, 'end', 'day').start).toBe(base.start);
  });
  it('keeps zoom alignment when extending', () => {
    const wk = { start: d(2026, 10, 12), end: new Date(2026, 10, 29, 23, 59, 59, 999) };
    expect(extendRangeInDirection(wk, 'start', 'week').start.getDay()).toBe(1);
    expect(extendRangeInDirection(wk, 'end', 'week').end.getDay()).toBe(0);
  });
  it('extends to include a date outside the range, and leaves an inside date alone', () => {
    const later = extendRangeToInclude(base, d(2026, 12, 15), 'day');
    expect(later.end.getTime()).toBeGreaterThanOrEqual(d(2026, 12, 15).getTime());
    expect(later.start).toBe(base.start);
    const earlier = extendRangeToInclude(base, d(2026, 9, 1), 'day');
    expect(earlier.start.getTime()).toBeLessThanOrEqual(d(2026, 9, 1).getTime());
    expect(extendRangeToInclude(base, d(2026, 11, 5), 'day')).toBe(base);
  });
  it('scroll shift for a start change is days x px per day', () => {
    expect(scrollShiftForStartChange(d(2026, 10, 25), d(2026, 10, 18), 40)).toBe(7 * 40);
    expect(scrollShiftForStartChange(d(2026, 10, 18), d(2026, 10, 25), 40)).toBe(-7 * 40);
  });
});
