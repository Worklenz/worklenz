import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GanttPhase, GanttTask, GanttViewMode } from '../types/gantt-types';
import {
  DEFAULT_WEEK_START_DAY,
  TimelineRange,
  computeTimelineRange,
  extendRangeInDirection,
  extendRangeToInclude,
  rangesEqual,
  unionRanges,
} from '../utils/timeline-range';

interface UseTimelineRangeArgs {
  tasks: GanttTask[];
  phases?: GanttPhase[];
  projectStart?: Date | null;
  projectEnd?: Date | null;
  viewMode: GanttViewMode;
  weekStartDay?: number;
  minWidthPx?: number;
}

/**
 * The roadmap's visible date range: the fitted base range (see computeTimelineRange) plus a
 * temporary extension used while dragging past the edge and by the Today button.
 *
 * The extension is dropped as soon as the base range is recalculated to something different
 * (task / subtask / phase / project dates or zoom changed) or when `clearExtension` is called
 * (after a drop). Until then the range never shrinks.
 */
export function useTimelineRange({
  tasks,
  phases,
  projectStart,
  projectEnd,
  viewMode,
  weekStartDay = DEFAULT_WEEK_START_DAY,
  minWidthPx = 0,
}: UseTimelineRangeArgs) {
  const base = useMemo(
    () =>
      computeTimelineRange({
        tasks,
        phases,
        projectStart,
        projectEnd,
        viewMode,
        weekStartDay,
        minWidthPx,
      }),
    [tasks, phases, projectStart, projectEnd, viewMode, weekStartDay, minWidthPx]
  );

  // Keep the base object identity stable while its values are unchanged (tasks are rebuilt
  // on every poll/socket patch), so downstream memos don't rebuild for nothing.
  const stableBaseRef = useRef(base);
  if (!rangesEqual(stableBaseRef.current, base)) stableBaseRef.current = base;
  const stableBase = stableBaseRef.current;

  const [extension, setExtension] = useState<{ base: TimelineRange; range: TimelineRange } | null>(
    null
  );

  // An extension only lives for the base range it was made against.
  const activeExtension = extension && extension.base === stableBase ? extension.range : null;

  const dateRange = useMemo(
    () => unionRanges(stableBase, activeExtension),
    [stableBase, activeExtension]
  );

  const stableRangeRef = useRef(dateRange);
  if (!rangesEqual(stableRangeRef.current, dateRange)) stableRangeRef.current = dateRange;

  const dateRangeRef = useRef(stableRangeRef.current);
  dateRangeRef.current = stableRangeRef.current;
  const baseRef = useRef(stableBase);
  baseRef.current = stableBase;

  const setExtended = useCallback((next: TimelineRange) => {
    if (rangesEqual(next, dateRangeRef.current)) return;
    setExtension({ base: baseRef.current, range: next });
  }, []);

  /** Grow the range one margin toward `direction` (drag/resize approaching an edge). */
  const extendToward = useCallback(
    (direction: 'start' | 'end') => {
      setExtended(extendRangeInDirection(dateRangeRef.current, direction, viewMode, weekStartDay));
    },
    [setExtended, viewMode, weekStartDay]
  );

  /** Make sure `date` is inside the range. Returns the resulting range. */
  const extendToInclude = useCallback(
    (date: Date): TimelineRange => {
      const next = extendRangeToInclude(dateRangeRef.current, date, viewMode, weekStartDay);
      setExtended(next);
      return next;
    },
    [setExtended, viewMode, weekStartDay]
  );

  /** Drop any temporary extension and fall back to the fitted range (after a drop). */
  const clearExtension = useCallback(() => setExtension(null), []);

  return {
    dateRange: stableRangeRef.current,
    baseRange: stableBase,
    extendToward,
    extendToInclude,
    clearExtension,
  };
}

const DAY_MS = 86400000;

function dayDiff(from: Date, to: Date): number {
  return Math.round(
    (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
      Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
      DAY_MS
  );
}

/**
 * New scrollLeft that keeps the same date at the left edge of the viewport when the range
 * start and/or pixels-per-day change.
 */
export function anchoredScrollLeft(
  prev: { start: Date; pxPerDay: number },
  scrollLeft: number,
  next: { start: Date; pxPerDay: number }
): number {
  const dateAtEdgeInDays = scrollLeft / prev.pxPerDay; // days since prev.start
  const shiftDays = dayDiff(next.start, prev.start); // prev.start expressed from next.start
  return Math.max(0, (shiftDays + dateAtEdgeInDays) * next.pxPerDay);
}

/**
 * When the range start moves (grows or shrinks), shift the horizontal scroll by the same
 * amount so what the user is looking at doesn't jump. Runs before paint. Zoom changes are
 * skipped — they have their own re-centering.
 */
export function useRangeScrollAnchor(
  rangeStart: Date,
  pxPerDay: number,
  viewMode: GanttViewMode,
  getScrollElement: () => { scrollLeft: number } | null
) {
  const prevRef = useRef<{ start: Date; pxPerDay: number; viewMode: GanttViewMode } | null>(null);

  useLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { start: rangeStart, pxPerDay, viewMode };
    if (!prev || prev.viewMode !== viewMode) return;
    if (prev.start.getTime() === rangeStart.getTime() && prev.pxPerDay === pxPerDay) return;

    const el = getScrollElement();
    if (!el) return;
    const next = anchoredScrollLeft(prev, el.scrollLeft, { start: rangeStart, pxPerDay });
    if (Math.abs(next - el.scrollLeft) >= 0.5) el.scrollLeft = next;
  }, [rangeStart, pxPerDay, viewMode, getScrollElement]);
}
