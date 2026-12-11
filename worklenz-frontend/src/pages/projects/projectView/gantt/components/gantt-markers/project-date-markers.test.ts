import { describe, expect, it } from 'vitest';
import { UnifiedTimelineCalculator } from '../../utils/unified-timeline-calculator';
import { GanttViewMode } from '../../types/gantt-types';
import {
  MARKER_ROW_HEIGHT,
  computeProjectDateMarkers,
  extendRangeWithProjectDates,
  markerStripHeight,
  parseProjectDate,
} from './project-date-markers';

const range = { start: new Date(2025, 0, 1), end: new Date(2028, 11, 31, 23, 59, 59, 999) };
const labels = { start: 'Project start · 6 Jan', end: 'Project end · 28 Feb' };
const START = new Date(2026, 0, 6);
const END = new Date(2026, 1, 28);
const MODES: Array<[GanttViewMode, number]> = [
  ['day', 40],
  ['week', 20],
  ['month', 4],
  ['quarter', 1.5],
  ['year', 0.4],
];
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86400000);

const compute = (calc: UnifiedTimelineCalculator | null, s: Date | null, e: Date | null) =>
  computeProjectDateMarkers({
    calculator: calc,
    totalWidth: calc?.getTotalWidth() ?? 0,
    startDate: s,
    endDate: e,
    labels,
  });

describe('marker x-position at every zoom level', () => {
  it.each(MODES)('%s: start on its day\'s left edge, end on its day\'s right edge', (mode, pxPerDay) => {
    const calc = new UnifiedTimelineCalculator(mode, range, pxPerDay);
    const [start, end] = compute(calc, START, END);
    expect(start.kind).toBe('start');
    expect(end.kind).toBe('end');
    expect(start.x).toBeCloseTo(daysBetween(range.start, START) * pxPerDay, 5);
    expect(end.x).toBeCloseTo((daysBetween(range.start, END) + 1) * pxPerDay, 5);
    expect(end.x).toBeGreaterThan(start.x);
  });

  it('uses the same date-to-x maths as task bars', () => {
    const calc = new UnifiedTimelineCalculator('month', range, 4);
    const [start] = compute(calc, START, null);
    expect(start.x).toBe(calc.calculateTaskPosition(START, START).left);
  });
});

describe('which markers appear', () => {
  const calc = new UnifiedTimelineCalculator('day', range, 40);
  it('only the start when only the start is set', () => {
    expect(compute(calc, START, null).map(m => m.kind)).toEqual(['start']);
  });
  it('only the end when only the end is set', () => {
    expect(compute(calc, null, END).map(m => m.kind)).toEqual(['end']);
  });
  it('nothing, and no header strip, when neither is set', () => {
    const markers = compute(calc, null, null);
    expect(markers).toEqual([]);
    expect(markerStripHeight(markers)).toBe(0);
  });
  it('nothing without a calculator', () => {
    expect(compute(null, START, END)).toEqual([]);
  });
});

describe('labels', () => {
  it('stay on one row when the dates are far apart', () => {
    const markers = compute(new UnifiedTimelineCalculator('day', range, 40), START, END);
    expect(markers.map(m => m.stack)).toEqual([0, 0]);
    expect(markerStripHeight(markers)).toBe(MARKER_ROW_HEIGHT);
  });

  it('stack on two rows when both dates are the same day, so neither is hidden', () => {
    const day = new Date(2026, 2, 10);
    for (const [mode, px] of MODES) {
      const markers = compute(new UnifiedTimelineCalculator(mode, range, px), day, day);
      expect(markers.map(m => m.stack).sort()).toEqual([0, 1]);
      expect(markerStripHeight(markers)).toBe(2 * MARKER_ROW_HEIGHT);
    }
  });

  it('stack when zoomed out far enough that labels would collide', () => {
    const markers = compute(new UnifiedTimelineCalculator('year', range, 0.4), START, END);
    expect(markers.map(m => m.stack)).toEqual([0, 1]);
  });

  it('flip to the left of the dot near the right edge instead of being clipped', () => {
    const calc = new UnifiedTimelineCalculator('day', range, 40);
    const [marker] = compute(calc, new Date(2028, 11, 30), null);
    expect(marker.flip).toBe(true);
  });
});

describe('parseProjectDate', () => {
  it('reads the calendar day from a date string without a time zone shift', () => {
    expect(parseProjectDate('2026-01-06')).toEqual(new Date(2026, 0, 6));
    expect(parseProjectDate('2026-01-06T00:00:00.000Z')).toEqual(new Date(2026, 0, 6));
    expect(parseProjectDate('2026-12-31T23:30:00.000Z')).toEqual(new Date(2026, 11, 31));
  });
  it('returns null for empty or invalid values', () => {
    expect(parseProjectDate(null)).toBeNull();
    expect(parseProjectDate(undefined)).toBeNull();
    expect(parseProjectDate('')).toBeNull();
    expect(parseProjectDate('not a date')).toBeNull();
  });
});

describe('extendRangeWithProjectDates', () => {
  it('keeps the same range object when both dates are already inside', () => {
    expect(extendRangeWithProjectDates(range, START, END)).toBe(range);
    expect(extendRangeWithProjectDates(range, null, null)).toBe(range);
  });
  it('widens to whole months to include an early start and a late end', () => {
    const wide = extendRangeWithProjectDates(range, new Date(2019, 4, 17), new Date(2033, 6, 9));
    expect(wide.start).toEqual(new Date(2019, 4, 1));
    expect(wide.end.getFullYear()).toBe(2033);
    expect(wide.end.getMonth()).toBe(6);
    expect(wide.end.getDate()).toBe(31);
  });
  it('widens for a single date', () => {
    expect(extendRangeWithProjectDates(range, new Date(2020, 1, 3), null).start).toEqual(new Date(2020, 1, 1));
    expect(extendRangeWithProjectDates(range, null, new Date(2031, 1, 3)).end.getFullYear()).toBe(2031);
  });
  it('puts both far dates on the calculator timeline with a valid position', () => {
    const wide = extendRangeWithProjectDates(range, new Date(2019, 4, 17), new Date(2033, 6, 9));
    const calc = new UnifiedTimelineCalculator('month', wide, 4);
    const [start, end] = compute(calc, new Date(2019, 4, 17), new Date(2033, 6, 9));
    expect(start.x).toBeGreaterThan(0);
    expect(end.x).toBeLessThan(calc.getTotalWidth());
  });
});
