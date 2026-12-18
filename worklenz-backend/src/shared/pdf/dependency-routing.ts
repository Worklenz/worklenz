/**
 * Orthogonal dependency routing for the Roadmap (Gantt) chart.
 *
 * Pure geometry, no DOM or React, so it can be unit-tested.
 * Backend copy of worklenz-frontend gantt/utils/dependency-routing.ts so the PDF draws the same routes as the screen.
 * Keep the two in step.
 *
 * The routing idea (short stub out of the bar, a detour through the gap between rows
 * for backward links, arrowhead touching the target edge, links drawn under the bars)
 * follows the approach of the MIT-licensed SVAR gantt-store (updateLink / getLineCoords /
 * getArrowCoords). The code here is an independent implementation for our model, so no
 * SVAR source is copied.
 *
 * Direction: `from` is where the line starts (it leaves the RIGHT edge of `from`) and `to` is
 * where it ends (it enters the LEFT edge of `to`, arrowhead pointing into it). The caller
 * decides which task is `from` and which is `to`.
 */

export interface Point {
  x: number;
  y: number;
}

/** Geometry of one rendered bar, in the chart container's coordinate space. */
export interface BarGeometry {
  /** Left edge (for a milestone: the diamond's left tip). */
  left: number;
  /** Right edge (for a milestone: the diamond's right tip). */
  right: number;
  centerY: number;
  /** Top and bottom of the bar's row; the row boundary is the gridline "gap". */
  rowTop: number;
  rowBottom: number;
  isMilestone?: boolean;
}

export interface RouteOptions {
  /** Length of the horizontal stub out of / into a bar. Default 16. */
  stub?: number;
  /** Distance between vertical channels of links that share a bar. Default 8. */
  laneStep?: number;
  /** Max spread of exit/entry points around the bar centre. Default 4 (so +-4 px). */
  portSpread?: number;
  /** Index / count of this link among links leaving the same `from` bar. */
  outLane?: number;
  outCount?: number;
  /** Index / count of this link among links entering the same `to` bar. */
  inLane?: number;
  inCount?: number;
  arrowLength?: number;
  arrowHalfWidth?: number;
}

export interface RouteResult {
  points: Point[];
  /** Triangle: base corner, tip (on the target edge), base corner. */
  arrowPoints: Point[];
}

export const DEFAULT_STUB = 16;
export const DEFAULT_LANE_STEP = 8;
export const DEFAULT_PORT_SPREAD = 4;
export const DEFAULT_ARROW_LENGTH = 7;
export const DEFAULT_ARROW_HALF_WIDTH = 4;
/** Horizontal room the final run needs before a link counts as "forward". */
const MIN_FORWARD_RUN = 8;
/** Gap-run offsets stay inside the free band between two bars of adjacent rows. */
const GAP_LANE_STEP = 3;
const GAP_LANE_MAX = 6;
/** Gap runs sit this far inside the target's row so the 1px row border never hides them. */
const GAP_INSET = 4;

const resolve = (options: RouteOptions = {}) => ({
  stub: options.stub ?? DEFAULT_STUB,
  laneStep: options.laneStep ?? DEFAULT_LANE_STEP,
  portSpread: options.portSpread ?? DEFAULT_PORT_SPREAD,
  outLane: options.outLane ?? 0,
  outCount: Math.max(1, options.outCount ?? 1),
  inLane: options.inLane ?? 0,
  inCount: Math.max(1, options.inCount ?? 1),
  arrowLength: options.arrowLength ?? DEFAULT_ARROW_LENGTH,
  arrowHalfWidth: options.arrowHalfWidth ?? DEFAULT_ARROW_HALF_WIDTH,
});

/** Spread `count` ports evenly over [-spread, +spread]; a single port sits on the centre. */
const portOffset = (lane: number, count: number, spread: number): number => {
  if (count <= 1) return 0;
  return -spread + (lane * 2 * spread) / (count - 1);
};

/** Drop repeated points and merge collinear ones so every vertex is a real corner. */
const simplify = (points: Point[]): Point[] => {
  const deduped: Point[] = [];
  for (const p of points) {
    const last = deduped[deduped.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) deduped.push(p);
  }
  const out: Point[] = [];
  for (const p of deduped) {
    while (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      const collinear = (a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y);
      if (!collinear) break;
      out.pop();
    }
    out.push(p);
  }
  return out;
};

export const buildArrowPoints = (
  end: Point,
  length = DEFAULT_ARROW_LENGTH,
  halfWidth = DEFAULT_ARROW_HALF_WIDTH
): Point[] => [
  { x: end.x - length, y: end.y - halfWidth },
  { x: end.x, y: end.y },
  { x: end.x - length, y: end.y + halfWidth },
];

/**
 * Route a link from the right edge of `from` into the left edge of `to`.
 *
 * Forward (`to` starts far enough right of the exit stub): stub, vertical at the stub x,
 * horizontal into the edge. Otherwise (backward, overlapping or same row): stub, vertical to
 * the row gap on the target's side, horizontal along the gap to one stub left of `to`,
 * vertical to the target's centre, then right into the edge.
 */
export const routeDependency = (
  from: BarGeometry,
  to: BarGeometry,
  options: RouteOptions = {}
): RouteResult => {
  const o = resolve(options);

  const y1 = from.centerY + (from.isMilestone ? 0 : portOffset(o.outLane, o.outCount, o.portSpread));
  const y2 = to.centerY + (to.isMilestone ? 0 : portOffset(o.inLane, o.inCount, o.portSpread));

  const start: Point = { x: from.right, y: y1 };
  const end: Point = { x: to.left, y: y2 };

  const outX = from.right + o.stub + o.outLane * o.laneStep;
  const sameRow = Math.abs(to.centerY - from.centerY) < 1;
  // Same row with the target to the right of the source: a straight run on the centre line
  // is already clean, even when the gap is too small for a stub.
  const isForward = sameRow ? to.left >= from.right : to.left - outX >= MIN_FORWARD_RUN;

  let points: Point[];
  if (isForward) {
    points = sameRow && to.left - outX < MIN_FORWARD_RUN
      ? [start, end]
      : [start, { x: outX, y: y1 }, { x: outX, y: y2 }, end];
  } else {
    // Entry channel: lanes step left so lines into one target never share a vertical.
    const inX = to.left - o.stub - (o.inCount - 1 - o.inLane) * o.laneStep;

    let gapBase: number;
    if (sameRow) {
      gapBase = to.rowBottom - GAP_INSET; // same row: detour through the gap below
    } else if (to.centerY > from.centerY) {
      gapBase = to.rowTop + GAP_INSET; // successor below: gap above its row
    } else {
      gapBase = to.rowBottom - GAP_INSET; // successor above: gap below its row
    }
    const gapShift = Math.max(
      -GAP_LANE_MAX,
      Math.min(GAP_LANE_MAX, (o.inLane - (o.inCount - 1) / 2) * GAP_LANE_STEP)
    );
    const gapY = gapBase + gapShift;

    points = [
      start,
      { x: outX, y: y1 },
      { x: outX, y: gapY },
      { x: inX, y: gapY },
      { x: inX, y: y2 },
      end,
    ];
  }

  return {
    points: simplify(points),
    arrowPoints: buildArrowPoints(end, o.arrowLength, o.arrowHalfWidth),
  };
};

/**
 * Short stub for a link whose other end is hidden (filtered out, or no visible ancestor).
 * It starts/ends on the visible bar and points off the row edge toward where the hidden
 * task would be (`direction`).
 */
export const routeHiddenStub = (
  visible: BarGeometry,
  visibleEnd: 'from' | 'to',
  direction: 'up' | 'down',
  options: RouteOptions = {}
): RouteResult => {
  const o = resolve(options);
  const lane = visibleEnd === 'from' ? o.outLane : o.inLane;
  const count = visibleEnd === 'from' ? o.outCount : o.inCount;
  const y = visible.centerY + (visible.isMilestone ? 0 : portOffset(lane, count, o.portSpread));
  const edgeY = direction === 'up' ? visible.rowTop : visible.rowBottom;

  if (visibleEnd === 'from') {
    const x = visible.right + o.stub + o.outLane * o.laneStep;
    const tip: Point = { x, y: edgeY };
    return {
      points: simplify([{ x: visible.right, y }, { x, y }, tip]),
      arrowPoints: [],
    };
  }

  const x = visible.left - o.stub - (o.inCount - 1 - o.inLane) * o.laneStep;
  const end: Point = { x: visible.left, y };
  return {
    points: simplify([{ x, y: edgeY }, { x, y }, end]),
    arrowPoints: buildArrowPoints(end, o.arrowLength, o.arrowHalfWidth),
  };
};

export interface LaneLink {
  id: string;
  fromId: string;
  toId: string;
  fromCenterY: number;
  toCenterY: number;
}

export interface LaneAssignment {
  outLane: number;
  outCount: number;
  inLane: number;
  inCount: number;
}

/** Give every link its own lane among links that leave the same bar / enter the same bar. */
export const assignLanes = (links: LaneLink[]): Map<string, LaneAssignment> => {
  const byFrom = new Map<string, LaneLink[]>();
  const byTo = new Map<string, LaneLink[]>();
  links.forEach(link => {
    (byFrom.get(link.fromId) ?? byFrom.set(link.fromId, []).get(link.fromId)!).push(link);
    (byTo.get(link.toId) ?? byTo.set(link.toId, []).get(link.toId)!).push(link);
  });

  const result = new Map<string, LaneAssignment>();
  const ensure = (id: string): LaneAssignment => {
    let entry = result.get(id);
    if (!entry) {
      entry = { outLane: 0, outCount: 1, inLane: 0, inCount: 1 };
      result.set(id, entry);
    }
    return entry;
  };

  byFrom.forEach(group => {
    group.sort((a, b) => a.toCenterY - b.toCenterY || a.id.localeCompare(b.id));
    group.forEach((link, i) => {
      const e = ensure(link.id);
      e.outLane = i;
      e.outCount = group.length;
    });
  });
  byTo.forEach(group => {
    group.sort((a, b) => a.fromCenterY - b.fromCenterY || a.id.localeCompare(b.id));
    group.forEach((link, i) => {
      const e = ensure(link.id);
      e.inLane = i;
      e.inCount = group.length;
    });
  });
  return result;
};

/**
 * Nearest visible bar for a task: the task itself, else its closest ancestor that has a
 * rendered bar (a collapsed phase's summary bar, or a collapsed parent task). Null when no
 * ancestor is visible (e.g. filtered out), in which case the caller draws a stub.
 */
export const resolveVisibleAnchor = (
  taskId: string,
  parentOf: ReadonlyMap<string, string | undefined>,
  isVisible: (id: string) => boolean
): string | null => {
  const seen = new Set<string>();
  let current: string | undefined = taskId;
  while (current && !seen.has(current)) {
    if (isVisible(current)) return current;
    seen.add(current);
    current = parentOf.get(current);
  }
  return null;
};

export const pointsToPath = (points: Point[]): string =>
  points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

export const polylineLength = (points: Point[]): number => {
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.abs(points[i + 1].x - points[i].x) + Math.abs(points[i + 1].y - points[i].y);
  }
  return total;
};

/** Point halfway along an orthogonal polyline (where the remove control sits). */
export const polylineMidpoint = (points: Point[]): Point => {
  if (points.length === 0) return { x: 0, y: 0 };
  let remaining = polylineLength(points) / 2;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (len >= remaining && len > 0) {
      const t = remaining / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= len;
  }
  return points[points.length - 1];
};
