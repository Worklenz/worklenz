import type { GanttPhase, GanttTask, GanttViewMode } from '../types/gantt-types';
import { getColumnWidth } from '../constants/gantt-constants';

export interface TimelineRange {
  start: Date;
  end: Date;
}

export interface TimelineRangeInput {
  /** Task tree (children / sub_tasks are walked). Unscheduled tasks are ignored. */
  tasks: GanttTask[];
  /** Phases with their own dates. Phases without dates contribute nothing (their tasks do). */
  phases?: GanttPhase[];
  projectStart?: Date | null;
  projectEnd?: Date | null;
  viewMode: GanttViewMode;
  /** 0 = Sunday … 6 = Saturday. Defaults to Monday. */
  weekStartDay?: number;
  /** Visible chart width in px. Day/Week ranges are extended at the end until they fill it. */
  minWidthPx?: number;
  /** Reference "today" (injectable for tests). */
  today?: Date;
}

export const DEFAULT_WEEK_START_DAY = 1;

const DAY_MS = 86400000;

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function daysBetween(from: Date, to: Date): number {
  return Math.round(
    (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
      Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
      DAY_MS
  );
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value as string);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Margin on each side, per zoom level. */
function applyMargin(d: Date, viewMode: GanttViewMode, sign: 1 | -1): Date {
  switch (viewMode) {
    case 'day':
      return addDays(d, 7 * sign);
    case 'week':
      return addDays(d, 14 * sign);
    case 'month':
      return new Date(d.getFullYear(), d.getMonth() + sign, d.getDate());
    case 'quarter':
    case 'year':
      return new Date(d.getFullYear(), d.getMonth() + 3 * sign, d.getDate());
  }
}

/** Snap a date down to the start of its zoom unit. */
function floorToUnit(d: Date, viewMode: GanttViewMode, weekStartDay: number): Date {
  switch (viewMode) {
    case 'day':
      return startOfDay(d);
    case 'week': {
      const diff = (d.getDay() - weekStartDay + 7) % 7;
      return addDays(startOfDay(d), -diff);
    }
    case 'month':
      return new Date(d.getFullYear(), d.getMonth(), 1);
    case 'quarter':
      return new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1);
    case 'year':
      return new Date(d.getFullYear(), 0, 1);
  }
}

/** Snap a date up to the last day (23:59:59.999) of its zoom unit. */
function ceilToUnit(d: Date, viewMode: GanttViewMode, weekStartDay: number): Date {
  switch (viewMode) {
    case 'day':
      return endOfDay(d);
    case 'week': {
      const diff = (d.getDay() - weekStartDay + 7) % 7;
      return endOfDay(addDays(d, 6 - diff));
    }
    case 'month':
      return endOfDay(new Date(d.getFullYear(), d.getMonth() + 1, 0));
    case 'quarter':
      return endOfDay(new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3 + 3, 0));
    case 'year':
      return endOfDay(new Date(d.getFullYear(), 11, 31));
  }
}

/** Start of the unit that follows the one containing `endInclusive`. */
function nextUnitStart(endInclusive: Date): Date {
  return startOfDay(addDays(endInclusive, 1));
}

/** Min/max over every dated task, subtask and phase — a single O(n) pass, no allocation per node. */
function collectBounds(
  tasks: GanttTask[],
  phases: GanttPhase[] | undefined,
  acc: { min: number; max: number }
) {
  const visit = (start: unknown, end: unknown) => {
    const s = toDate(start);
    const e = toDate(end);
    // A task with only one date still has that date on the timeline.
    if (s) {
      const t = startOfDay(s).getTime();
      if (t < acc.min) acc.min = t;
      if (!e && t > acc.max) acc.max = t;
    }
    if (e) {
      const t = startOfDay(e).getTime();
      if (t > acc.max) acc.max = t;
      if (!s && t < acc.min) acc.min = t;
    }
  };

  const walk = (list: GanttTask[] | undefined) => {
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const task = list[i];
      visit(task.start_date, task.end_date);
      walk(task.children);
      walk(task.sub_tasks);
    }
  };

  walk(tasks);
  if (phases) {
    for (let i = 0; i < phases.length; i++) {
      visit(phases[i].start_date, phases[i].end_date);
    }
  }
}

function computeTimelineRangeUncached(input: TimelineRangeInput): TimelineRange {
  const { tasks, phases, viewMode, minWidthPx = 0 } = input;
  const weekStartDay = input.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  const today = startOfDay(input.today ?? new Date());

  const acc = { min: Infinity, max: -Infinity };
  collectBounds(tasks, phases, acc);

  const projectStart = toDate(input.projectStart);
  const projectEnd = toDate(input.projectEnd);
  for (const d of [projectStart, projectEnd]) {
    if (!d) continue;
    const t = startOfDay(d).getTime();
    if (t < acc.min) acc.min = t;
    if (t > acc.max) acc.max = t;
  }

  let rawStart: Date;
  let rawEnd: Date;

  if (acc.min === Infinity || acc.max === -Infinity) {
    // Nothing is dated: today − 1 week … today + 3 weeks.
    rawStart = addDays(today, -7);
    rawEnd = addDays(today, 21);
  } else {
    rawStart = applyMargin(new Date(acc.min), viewMode, -1);
    rawEnd = applyMargin(new Date(acc.max), viewMode, 1);
  }

  const start = floorToUnit(rawStart, viewMode, weekStartDay);
  let end = ceilToUnit(rawEnd, viewMode, weekStartDay);

  // Never narrower than the chart. Day/Week render at a fixed px-per-day, so the range is
  // extended (by whole units) until it fills the panel. Month/Quarter/Year are stretched to
  // the panel by the timeline calculator instead — extending them here would add years.
  if ((viewMode === 'day' || viewMode === 'week') && minWidthPx > 0) {
    const minDays = Math.ceil(minWidthPx / getColumnWidth(viewMode));
    const days = daysBetween(start, end) + 1;
    if (days < minDays) {
      end = ceilToUnit(addDays(start, minDays - 1), viewMode, weekStartDay);
    }
  }

  return { start, end };
}

// One-entry memo: the same inputs (by identity) return the same range object, so React
// dependency arrays and downstream memos don't churn when nothing relevant changed.
let lastInput: TimelineRangeInput | null = null;
let lastResult: TimelineRange | null = null;

export function computeTimelineRange(input: TimelineRangeInput): TimelineRange {
  const p = lastInput;
  if (
    p &&
    lastResult &&
    p.tasks === input.tasks &&
    p.phases === input.phases &&
    p.viewMode === input.viewMode &&
    p.weekStartDay === input.weekStartDay &&
    p.minWidthPx === input.minWidthPx &&
    p.today === input.today &&
    toDate(p.projectStart)?.getTime() === toDate(input.projectStart)?.getTime() &&
    toDate(p.projectEnd)?.getTime() === toDate(input.projectEnd)?.getTime()
  ) {
    return lastResult;
  }
  const result = computeTimelineRangeUncached(input);
  lastInput = input;
  lastResult = result;
  return result;
}

/** True when two ranges cover exactly the same span. */
export function rangesEqual(a: TimelineRange | null, b: TimelineRange | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.start.getTime() === b.start.getTime() && a.end.getTime() === b.end.getTime();
}

/**
 * Grow the range by one margin in `direction` (drag past the edge). Stays aligned to the
 * zoom unit; never shrinks.
 */
export function extendRangeInDirection(
  range: TimelineRange,
  direction: 'start' | 'end',
  viewMode: GanttViewMode,
  weekStartDay: number = DEFAULT_WEEK_START_DAY
): TimelineRange {
  if (direction === 'start') {
    return {
      start: floorToUnit(applyMargin(range.start, viewMode, -1), viewMode, weekStartDay),
      end: range.end,
    };
  }
  return {
    start: range.start,
    end: ceilToUnit(applyMargin(nextUnitStart(range.end), viewMode, 1), viewMode, weekStartDay),
  };
}

/**
 * Widen the range so it contains `date` (with one margin of room) — used by the Today button.
 * Returns the same object when `date` is already inside.
 */
export function extendRangeToInclude(
  range: TimelineRange,
  date: Date,
  viewMode: GanttViewMode,
  weekStartDay: number = DEFAULT_WEEK_START_DAY
): TimelineRange {
  const day = startOfDay(date);
  if (day >= range.start && day <= range.end) return range;
  if (day < range.start) {
    return {
      start: floorToUnit(applyMargin(day, viewMode, -1), viewMode, weekStartDay),
      end: range.end,
    };
  }
  return {
    start: range.start,
    end: ceilToUnit(applyMargin(day, viewMode, 1), viewMode, weekStartDay),
  };
}

/** Union of two ranges (either may be null). */
export function unionRanges(a: TimelineRange, b: TimelineRange | null): TimelineRange {
  if (!b) return a;
  const start = b.start < a.start ? b.start : a.start;
  const end = b.end > a.end ? b.end : a.end;
  return start === a.start && end === a.end ? a : { start, end };
}

/**
 * Pixels the scroll position must shift so the same date stays under the same pixel when the
 * range start moves (positive when the start moved earlier).
 */
export function scrollShiftForStartChange(
  oldStart: Date,
  newStart: Date,
  pxPerDay: number
): number {
  return daysBetween(newStart, oldStart) * pxPerDay;
}
