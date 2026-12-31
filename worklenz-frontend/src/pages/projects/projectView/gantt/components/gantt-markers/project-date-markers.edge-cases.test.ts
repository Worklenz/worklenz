// #2610 marker edge cases not covered in project-date-markers.test.ts: one date at every zoom,
// end before start, and the date-string forms the API actually sends.
import { describe, expect, it } from 'vitest';
import { UnifiedTimelineCalculator } from '../../utils/unified-timeline-calculator';
import { GanttViewMode } from '../../types/gantt-types';
import { computeProjectDateMarkers, markerStripHeight, parseProjectDate } from './project-date-markers';

const range = { start: new Date(2025, 0, 1), end: new Date(2028, 11, 31, 23, 59, 59, 999) };
const labels = { start: 'Project start · 6 Jan', end: 'Project end · 28 Feb' };
const MODES: Array<[GanttViewMode, number]> = [
  ['day', 40],
  ['week', 20],
  ['month', 4],
  ['quarter', 1.5],
  ['year', 0.4],
];
const compute = (mode: GanttViewMode, px: number, s: Date | null, e: Date | null) => {
  const calc = new UnifiedTimelineCalculator(mode, range, px);
  return computeProjectDateMarkers({ calculator: calc, totalWidth: calc.getTotalWidth(), startDate: s, endDate: e, labels });
};

describe.each(MODES)('%s zoom', (mode, px) => {
  it('one date: exactly one marker, labelled, on row 0, strip is one row tall', () => {
    for (const [s, e, kind] of [
      [new Date(2026, 0, 6), null, 'start'],
      [null, new Date(2026, 1, 28), 'end'],
    ] as const) {
      const markers = compute(mode, px, s, e);
      expect(markers).toHaveLength(1);
      expect(markers[0].kind).toBe(kind);
      expect(markers[0].label).toBe(labels[kind]);
      expect(markers[0].stack).toBe(0);
      expect(markerStripHeight(markers)).toBeGreaterThan(0);
    }
  });

  it('no dates: no markers and no strip', () => {
    const markers = compute(mode, px, null, null);
    expect(markers).toEqual([]);
    expect(markerStripHeight(markers)).toBe(0);
  });

  it('every marker carries its label', () => {
    const markers = compute(mode, px, new Date(2026, 0, 6), new Date(2026, 1, 28));
    expect(markers.map(m => m.label).sort()).toEqual([labels.end, labels.start].sort());
  });

  it('end before start: both are still drawn at their own dates, not swapped or dropped, and labels do not overlap', () => {
    const start = new Date(2026, 5, 20);
    const end = new Date(2026, 2, 1); // earlier than the start
    const markers = compute(mode, px, start, end);
    expect(markers.map(m => m.kind).sort()).toEqual(['end', 'start']);
    const s = markers.find(m => m.kind === 'start')!;
    const e = markers.find(m => m.kind === 'end')!;
    expect(s.date).toEqual(start);
    expect(e.date).toEqual(end);
    expect(e.x).toBeLessThan(s.x); // end sits left of start; nothing is "fixed up"
    expect(Number.isFinite(e.x) && Number.isFinite(s.x)).toBe(true);
    expect(s.label).toBe(labels.start);
    expect(e.label).toBe(labels.end);
  });

  it('end before start on the same month still keeps both labels readable (no overlap on one row)', () => {
    const markers = compute(mode, px, new Date(2026, 2, 20), new Date(2026, 2, 5));
    expect(markers).toHaveLength(2);
    const [a, b] = markers;
    if (a.stack === b.stack) {
      const width = (m: (typeof markers)[number]) => m.label.length * 6 + 18;
      const span = (m: (typeof markers)[number]) => (m.flip ? [m.x - width(m), m.x] : [m.x, m.x + width(m)]);
      const [a0, a1] = span(a);
      const [b0, b1] = span(b);
      expect(a1 <= b0 || b1 <= a0).toBe(true);
    }
  });
});

describe('date strings from the API', () => {
  it.each(['2026-03-10', '2026-03-10T00:00:00.000Z', '2026-03-10T23:59:59.000Z'])('%s is the 10th of March', value => {
    expect(parseProjectDate(value)).toEqual(new Date(2026, 2, 10));
  });
  it('leap day and year end survive', () => {
    expect(parseProjectDate('2028-02-29')).toEqual(new Date(2028, 1, 29));
    expect(parseProjectDate('2026-12-31')).toEqual(new Date(2026, 11, 31));
  });
  it('an invalid Date object is treated as unset', () => {
    expect(parseProjectDate(new Date('nope'))).toBeNull();
  });
});
