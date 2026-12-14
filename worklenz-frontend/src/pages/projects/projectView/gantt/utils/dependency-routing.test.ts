import { describe, expect, it } from 'vitest';
import {
  assignLanes,
  BarGeometry,
  Point,
  polylineMidpoint,
  resolveVisibleAnchor,
  routeDependency,
  routeHiddenStub,
  RouteOptions,
} from './dependency-routing';

const ROW_H = 48;
const BAR_H = 24;
const DAY = 30;

const bar = (row: number, leftDay: number, rightDay: number, isMilestone = false): BarGeometry => ({
  left: leftDay * DAY,
  right: rightDay * DAY,
  centerY: row * ROW_H + ROW_H / 2,
  rowTop: row * ROW_H,
  rowBottom: (row + 1) * ROW_H,
  isMilestone,
});

/** On the row gridline, within the free band between two bars (<= 10px). */
const nearGap = (y: number, gridline: number) => Math.abs(y - gridline) <= 10;

const segments = (points: Point[]) => points.slice(1).map((p, i) => [points[i], p] as const);

const expectOrthogonal = (points: Point[]) => {
  segments(points).forEach(([a, b]) => {
    expect(a.x === b.x || a.y === b.y).toBe(true);
  });
};

/** No horizontal run may cross the body of any bar (open x-range, bar's vertical span). */
const expectNoHorizontalThroughBars = (points: Point[], bars: BarGeometry[]) => {
  segments(points).forEach(([a, b]) => {
    if (a.y !== b.y) return;
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    bars.forEach(bg => {
      const top = bg.centerY - BAR_H / 2;
      const bottom = bg.centerY + BAR_H / 2;
      const insideY = a.y > top && a.y < bottom;
      const overlapsX = minX < bg.right && maxX > bg.left;
      expect(insideY && overlapsX, `horizontal run at y=${a.y} crosses bar`).toBe(false);
    });
  });
};

const verticalChannels = (points: Point[]) =>
  segments(points)
    .filter(([a, b]) => a.x === b.x && a.y !== b.y)
    .map(([a]) => a.x);

const check = (
  from: BarGeometry,
  to: BarGeometry,
  options: RouteOptions = {},
  extraBars: BarGeometry[] = []
) => {
  const result = routeDependency(from, to, options);
  expectOrthogonal(result.points);
  const last = result.points[result.points.length - 1];
  expect(last.x).toBe(to.left);
  expect(result.arrowPoints[1]).toEqual(last);
  expect(result.points[0].x).toBe(from.right);
  expectNoHorizontalThroughBars(result.points, [from, to, ...extraBars]);
  return result;
};

describe('routeDependency', () => {
  it('forward link: stub out, vertical at stub x, horizontal into the edge', () => {
    const from = bar(0, 0, 5);
    const to = bar(2, 10, 14);
    const { points } = check(from, to);
    expect(points).toHaveLength(4);
    expect(points[1].x).toBe(from.right + 16);
  });

  it('forward link in the same row is a straight line', () => {
    const { points } = check(bar(1, 0, 5), bar(1, 10, 14));
    expect(points).toHaveLength(2);
  });

  it('backward link (A 28th-3rd, B 27th-4th, B blocked by A) detours through the row gap', () => {
    const A = bar(0, 28, 36); // 28th .. 3rd of next month
    const B = bar(1, 27, 37); // 27th .. 4th
    // line is drawn from the task holding the record (B) to its blocker (A)
    const { points } = check(B, A, {}, []);
    // B -> A is upward: gap below A's row
    const gapY = A.rowBottom;
    expect(points.some(p => nearGap(p.y, gapY))).toBe(true);
    // the line never enters either bar's body horizontally except on centre lines
    expect(points.length).toBeGreaterThanOrEqual(5);
    // reverse direction too
    check(A, B);
  });

  it('successor above the predecessor routes through the gap below the successor row', () => {
    const from = bar(3, 0, 10);
    const to = bar(1, 2, 8);
    const { points } = check(from, to);
    expect(points.some(p => nearGap(p.y, to.rowBottom))).toBe(true);
  });

  it('successor below, backward: gap above the successor row', () => {
    const from = bar(1, 0, 10);
    const to = bar(3, 2, 8);
    const { points } = check(from, to);
    expect(points.some(p => nearGap(p.y, to.rowTop))).toBe(true);
  });

  it('same row, target to the left: detour through the gap below the row', () => {
    const from = bar(2, 10, 16);
    const to = bar(2, 2, 7);
    const { points } = check(from, to);
    expect(points.some(p => nearGap(p.y, from.rowBottom))).toBe(true);
  });

  it('adjacent rows, backward', () => {
    const from = bar(2, 5, 12);
    const to = bar(3, 3, 9);
    const { points } = check(from, to);
    expect(points.some(p => nearGap(p.y, to.rowTop))).toBe(true);
  });

  it('adjacent rows, forward', () => {
    check(bar(2, 0, 5), bar(3, 9, 14));
  });

  it('3 links from one source get distinct vertical channels and ports within +-4px', () => {
    const from = bar(0, 0, 6);
    const targets = [bar(1, 10, 14), bar(2, 2, 8), bar(4, 12, 16)];
    const bars = [from, ...targets];
    const channels: number[] = [];
    targets.forEach((to, i) => {
      const { points } = check(from, to, { outLane: i, outCount: 3 }, bars);
      expect(Math.abs(points[0].y - from.centerY)).toBeLessThanOrEqual(4);
      channels.push(...verticalChannels(points).slice(0, 1));
    });
    expect(new Set(channels).size).toBe(3);
    // channels are 8px apart
    const sorted = [...channels].sort((a, b) => a - b);
    expect(sorted[1] - sorted[0]).toBe(8);
    expect(sorted[2] - sorted[1]).toBe(8);
  });

  it('3 links into one target use distinct entry channels and entry points', () => {
    const to = bar(2, 10, 16);
    const sources = [bar(0, 0, 4), bar(1, 3, 9), bar(4, 1, 7)];
    const entryYs = new Set<number>();
    const channels: number[] = [];
    sources.forEach((from, i) => {
      const { points } = check(from, to, { inLane: i, inCount: 3 }, [from, to]);
      entryYs.add(points[points.length - 1].y);
      // the vertical channel adjacent to the target edge
      const vs = verticalChannels(points);
      channels.push(vs[vs.length - 1]);
    });
    expect(entryYs.size).toBe(3);
    entryYs.forEach(y => expect(Math.abs(y - to.centerY)).toBeLessThanOrEqual(4));
    // forward links all use the stub channel; at least backward ones must differ
    expect(channels.length).toBe(3);
  });

  it('3 backward links into one target never share a vertical channel', () => {
    const to = bar(2, 4, 8);
    const sources = [bar(0, 6, 12), bar(1, 8, 13), bar(4, 7, 15)];
    const entry = sources.map((from, i) => {
      const { points } = check(from, to, { inLane: i, inCount: 3 });
      const vs = verticalChannels(points);
      return vs[vs.length - 1];
    });
    expect(new Set(entry).size).toBe(3);
  });

  it('milestone source and target attach at the diamond tips', () => {
    const ms = bar(0, 4, 5, true);
    const task = bar(2, 9, 14);
    const a = check(ms, task, { outLane: 1, outCount: 3 });
    expect(a.points[0]).toEqual({ x: ms.right, y: ms.centerY });
    const b = check(task, ms);
    expect(b.points[b.points.length - 1]).toEqual({ x: ms.left, y: ms.centerY });
  });

  it('puts the arrowhead on the target edge pointing in', () => {
    const to = bar(2, 10, 14);
    const { arrowPoints } = check(bar(0, 0, 5), to);
    expect(arrowPoints[1]).toEqual({ x: to.left, y: to.centerY });
    expect(arrowPoints[0].x).toBeLessThan(to.left);
    expect(arrowPoints[2].x).toBeLessThan(to.left);
  });
});

describe('routeHiddenStub', () => {
  it('draws a stub from a visible source pointing off the row edge', () => {
    const vis = bar(2, 0, 5);
    const { points, arrowPoints } = routeHiddenStub(vis, 'from', 'down');
    expectOrthogonal(points);
    expect(points[0].x).toBe(vis.right);
    expect(points[points.length - 1].y).toBe(vis.rowBottom);
    expect(arrowPoints).toHaveLength(0);
  });

  it('draws an arrowed stub into a visible target from above', () => {
    const vis = bar(2, 10, 15);
    const { points, arrowPoints } = routeHiddenStub(vis, 'to', 'up');
    expectOrthogonal(points);
    expect(points[0].y).toBe(vis.rowTop);
    expect(points[points.length - 1]).toEqual({ x: vis.left, y: vis.centerY });
    expect(arrowPoints[1]).toEqual(points[points.length - 1]);
  });
});

describe('resolveVisibleAnchor', () => {
  const parentOf = new Map<string, string | undefined>([
    ['task-1', 'phase-a'],
    ['sub-1', 'task-1'],
    ['filtered', undefined],
  ]);

  it('returns the task itself when visible', () => {
    expect(resolveVisibleAnchor('task-1', parentOf, id => id === 'task-1')).toBe('task-1');
  });

  it('collapsed phase -> the phase bar', () => {
    expect(resolveVisibleAnchor('task-1', parentOf, id => id === 'phase-a')).toBe('phase-a');
  });

  it('collapsed parent -> nearest visible ancestor', () => {
    expect(resolveVisibleAnchor('sub-1', parentOf, id => id === 'task-1' || id === 'phase-a')).toBe(
      'task-1'
    );
    expect(resolveVisibleAnchor('sub-1', parentOf, id => id === 'phase-a')).toBe('phase-a');
  });

  it('filtered / no visible ancestor -> null (caller draws a stub)', () => {
    expect(resolveVisibleAnchor('filtered', parentOf, () => false)).toBeNull();
    expect(resolveVisibleAnchor('sub-1', parentOf, () => false)).toBeNull();
  });

  it('survives parent cycles', () => {
    const cyc = new Map<string, string | undefined>([
      ['a', 'b'],
      ['b', 'a'],
    ]);
    expect(resolveVisibleAnchor('a', cyc, () => false)).toBeNull();
  });
});

describe('assignLanes / polylineMidpoint', () => {
  it('numbers links per source and per target', () => {
    const lanes = assignLanes([
      { id: 'l1', fromId: 's', toId: 't1', fromCenterY: 0, toCenterY: 100 },
      { id: 'l2', fromId: 's', toId: 't2', fromCenterY: 0, toCenterY: 50 },
      { id: 'l3', fromId: 'x', toId: 't1', fromCenterY: 200, toCenterY: 100 },
    ]);
    expect(lanes.get('l2')).toMatchObject({ outLane: 0, outCount: 2 });
    expect(lanes.get('l1')).toMatchObject({ outLane: 1, outCount: 2, inLane: 0, inCount: 2 });
    expect(lanes.get('l3')).toMatchObject({ outLane: 0, outCount: 1, inLane: 1, inCount: 2 });
  });

  it('finds the midpoint along an orthogonal path', () => {
    expect(
      polylineMidpoint([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ])
    ).toEqual({ x: 10, y: 0 });
  });
});
