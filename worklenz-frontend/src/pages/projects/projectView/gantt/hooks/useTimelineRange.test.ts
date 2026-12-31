import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GanttTask } from '../types/gantt-types';
import { anchoredScrollLeft, useRangeScrollAnchor, useTimelineRange } from './useTimelineRange';

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const fmt = (x: Date) =>
  `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const mk = (s: Date, e: Date) =>
  [{ id: 'a', name: 'a', start_date: s, end_date: e, progress: 0 }] as GanttTask[];

describe('useTimelineRange', () => {
  it('fits the range to the tasks and recalculates when dates or project dates change', () => {
    const { result, rerender } = renderHook(
      (p: { tasks: GanttTask[]; projectEnd?: Date }) =>
        useTimelineRange({ tasks: p.tasks, projectEnd: p.projectEnd, viewMode: 'day' }),
      { initialProps: { tasks: mk(d(2026, 11, 1), d(2026, 11, 14)) } as { tasks: GanttTask[]; projectEnd?: Date } }
    );
    expect([fmt(result.current.dateRange.start), fmt(result.current.dateRange.end)]).toEqual([
      '2026-10-25',
      '2026-11-21',
    ]);

    rerender({ tasks: mk(d(2026, 11, 1), d(2026, 11, 30)) });
    expect(fmt(result.current.dateRange.end)).toBe('2026-12-07');

    rerender({ tasks: mk(d(2026, 11, 1), d(2026, 11, 30)), projectEnd: d(2027, 2, 1) });
    expect(fmt(result.current.dateRange.end)).toBe('2027-02-08');
  });

  it('keeps the same range object when a rebuilt task list has the same dates', () => {
    const { result, rerender } = renderHook(
      (p: { tasks: GanttTask[] }) => useTimelineRange({ tasks: p.tasks, viewMode: 'day' }),
      { initialProps: { tasks: mk(d(2026, 11, 1), d(2026, 11, 14)) } }
    );
    const first = result.current.dateRange;
    rerender({ tasks: mk(d(2026, 11, 1), d(2026, 11, 14)) });
    expect(result.current.dateRange).toBe(first);
  });

  it('drag past the edge extends the range in that direction; the drop recalculates', () => {
    const tasks = mk(d(2026, 11, 1), d(2026, 11, 14));
    const { result } = renderHook(() => useTimelineRange({ tasks, viewMode: 'day' }));
    const before = result.current.dateRange;

    act(() => result.current.extendToward('end'));
    expect(result.current.dateRange.end.getTime()).toBeGreaterThan(before.end.getTime());
    expect(result.current.dateRange.start.getTime()).toBe(before.start.getTime());

    act(() => result.current.extendToward('start'));
    expect(result.current.dateRange.start.getTime()).toBeLessThan(before.start.getTime());

    act(() => result.current.clearExtension());
    expect(result.current.dateRange.start.getTime()).toBe(before.start.getTime());
    expect(result.current.dateRange.end.getTime()).toBe(before.end.getTime());
  });

  it('Today outside the range extends it, and it stays extended until dates change', () => {
    const { result, rerender } = renderHook(
      (p: { tasks: GanttTask[] }) => useTimelineRange({ tasks: p.tasks, viewMode: 'day' }),
      { initialProps: { tasks: mk(d(2020, 1, 1), d(2020, 1, 14)) } }
    );
    const today = new Date();
    expect(result.current.dateRange.end.getTime()).toBeLessThan(today.getTime());

    act(() => {
      result.current.extendToInclude(today);
    });
    expect(result.current.dateRange.end.getTime()).toBeGreaterThanOrEqual(today.getTime());

    rerender({ tasks: mk(d(2020, 1, 1), d(2020, 1, 14)) }); // unrelated re-render
    expect(result.current.dateRange.end.getTime()).toBeGreaterThanOrEqual(today.getTime());

    rerender({ tasks: mk(d(2020, 1, 1), d(2020, 2, 14)) }); // dates changed -> recalculated
    expect(result.current.dateRange.end.getTime()).toBeLessThan(today.getTime());
  });
});

describe('scroll position when the range start moves', () => {
  it('anchoredScrollLeft keeps the same date at the left edge', () => {
    // start moved 7 days earlier at 40px/day -> scroll moves right by 280px
    expect(
      anchoredScrollLeft(
        { start: d(2026, 10, 25), pxPerDay: 40 },
        400,
        { start: d(2026, 10, 18), pxPerDay: 40 }
      )
    ).toBe(680);
    // start moved later (range shrank) -> scroll moves left, never below 0
    expect(
      anchoredScrollLeft(
        { start: d(2026, 10, 25), pxPerDay: 40 },
        100,
        { start: d(2026, 11, 5), pxPerDay: 40 }
      )
    ).toBe(0);
  });

  it('useRangeScrollAnchor shifts scrollLeft by the same amount; zoom changes are left alone', () => {
    const el = { scrollLeft: 400 };
    const get = () => el;
    const { rerender } = renderHook(
      (p: { start: Date; px: number; mode: 'day' | 'week' }) =>
        useRangeScrollAnchor(p.start, p.px, p.mode, get),
      { initialProps: { start: d(2026, 10, 25), px: 40, mode: 'day' as const } }
    );
    expect(el.scrollLeft).toBe(400); // first render: nothing to compare

    rerender({ start: d(2026, 10, 18), px: 40, mode: 'day' });
    expect(el.scrollLeft).toBe(680);

    rerender({ start: d(2026, 10, 25), px: 40, mode: 'day' });
    expect(el.scrollLeft).toBe(400);

    rerender({ start: d(2026, 9, 1), px: 34, mode: 'week' as never });
    expect(el.scrollLeft).toBe(400); // zoom change: handled by the re-center logic instead
  });
});
