import {
  assignLanes,
  BarGeometry,
  Point,
  routeDependency,
  routeHiddenStub,
} from "./dependency-routing";

/**
 * Fixed geometry of the PDF roadmap chart. Rows have a fixed height and are split into pages by
 * count, so a row's position on its page is known and dependency lines can be drawn over the rows.
 */
export const CHART_ROW_HEIGHT = 22;
export const CHART_NAME_WIDTH = 168;
export const CHART_META_WIDTH = 148;
export const CHART_TIMELINE_WIDTH = 454;
/** Left border of the row + name + meta columns: where the timeline track starts. */
export const CHART_TRACK_LEFT = 1 + CHART_NAME_WIDTH + CHART_META_WIDTH;
export const CHART_ROWS_FIRST_PAGE = 17;
export const CHART_ROWS_NEXT_PAGE = 20;
const BAR_CENTER = 11;
const MIN_BAR_WIDTH = 3;
/** At most this many lines are drawn on the chart; the rest are counted, not drawn. */
export const CHART_MAX_LINES = 1000;

export interface ChartRowInput {
  id?: string;
  bar: { left: number; width: number } | null;
  dependencyLinks?: Array<{ relatedId?: string }>;
}

export interface ChartLine {
  key: string;
  points: Point[];
  arrowPoints: Point[];
}

export interface ChartPageLayout {
  /** Index of the first row of this page in the full list. */
  start: number;
  /** Row count on this page. */
  count: number;
  lines: ChartLine[];
}

export interface ChartLayout {
  pages: ChartPageLayout[];
  /** Links between two exported tasks that were not drawn: a task has no dates, or the line limit was reached. */
  undrawn: number;
}

export const splitChartRows = (total: number): Array<{ start: number; count: number }> => {
  if (total <= 0) return [{ start: 0, count: 0 }];
  const pages: Array<{ start: number; count: number }> = [];
  let start = 0;
  while (start < total) {
    const size = pages.length === 0 ? CHART_ROWS_FIRST_PAGE : CHART_ROWS_NEXT_PAGE;
    const count = Math.min(size, total - start);
    pages.push({ start, count });
    start += count;
  }
  return pages;
};

const geometry = (bar: { left: number; width: number }, localIndex: number): BarGeometry => {
  const left = CHART_TRACK_LEFT + bar.left * CHART_TIMELINE_WIDTH;
  const width = Math.max(MIN_BAR_WIDTH, bar.width * CHART_TIMELINE_WIDTH);
  return {
    left,
    right: left + width,
    centerY: localIndex * CHART_ROW_HEIGHT + BAR_CENTER,
    rowTop: localIndex * CHART_ROW_HEIGHT,
    rowBottom: (localIndex + 1) * CHART_ROW_HEIGHT,
  };
};

interface ResolvedLink {
  key: string;
  from: number;
  to: number;
}

/**
 * Route every dependency link onto the page(s) holding its ends. A link that crosses pages
 * is drawn as a short stub on each page, pointing up or down toward the other end.
 * Direction matches the screen: the line leaves the task that owns the dependency and
 * its arrow enters the task it depends on.
 */
export const layoutRoadmapChart = (rows: ChartRowInput[]): ChartLayout => {
  const indexById = new Map<string, number>();
  rows.forEach((row, index) => {
    if (row.id && !indexById.has(row.id)) indexById.set(row.id, index);
  });

  const links: ResolvedLink[] = [];
  const seen = new Set<string>();
  let undrawn = 0;
  rows.forEach((row, from) => {
    for (const link of row.dependencyLinks ?? []) {
      const to = link.relatedId ? indexById.get(link.relatedId) : undefined;
      if (to == null || to === from) continue;
      const key = `${from}>${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!rows[from].bar || !rows[to].bar || links.length >= CHART_MAX_LINES) {
        undrawn += 1;
        continue;
      }
      links.push({ key, from, to });
    }
  });

  const pages = splitChartRows(rows.length).map(({ start, count }): ChartPageLayout => {
    const end = start + count;
    const onPage = (index: number) => index >= start && index < end;
    const pageLinks = links.filter(link => onPage(link.from) || onPage(link.to));
    const lanes = assignLanes(
      pageLinks.map(link => ({
        id: link.key,
        fromId: onPage(link.from) ? `row:${link.from}` : `hidden-from:${link.key}`,
        toId: onPage(link.to) ? `row:${link.to}` : `hidden-to:${link.key}`,
        fromCenterY: onPage(link.from) ? (link.from - start) * CHART_ROW_HEIGHT : 0,
        toCenterY: onPage(link.to) ? (link.to - start) * CHART_ROW_HEIGHT : 0,
      }))
    );

    const lines: ChartLine[] = pageLinks.map(link => {
      const options = lanes.get(link.key) ?? {};
      const fromVisible = onPage(link.from);
      const toVisible = onPage(link.to);
      if (fromVisible && toVisible) {
        const route = routeDependency(
          geometry(rows[link.from].bar!, link.from - start),
          geometry(rows[link.to].bar!, link.to - start),
          options
        );
        return { key: link.key, points: route.points, arrowPoints: route.arrowPoints };
      }
      const visibleIndex = fromVisible ? link.from : link.to;
      const hiddenIndex = fromVisible ? link.to : link.from;
      const route = routeHiddenStub(
        geometry(rows[visibleIndex].bar!, visibleIndex - start),
        fromVisible ? "from" : "to",
        hiddenIndex < visibleIndex ? "up" : "down",
        options
      );
      return { key: link.key, points: route.points, arrowPoints: route.arrowPoints };
    });

    return { start, count, lines };
  });

  return { pages, undrawn };
};
