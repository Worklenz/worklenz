import {
  CHART_MAX_LINES,
  CHART_ROWS_FIRST_PAGE,
  CHART_ROWS_NEXT_PAGE,
  layoutRoadmapChart,
  splitChartRows,
} from "../shared/pdf/roadmap-chart-layout";

const bar = (left: number, width = 0.1) => ({ left, width });

describe("roadmap chart layout", () => {
  it("splits rows into a first page and fixed-size continuation pages", () => {
    const pages = splitChartRows(CHART_ROWS_FIRST_PAGE + CHART_ROWS_NEXT_PAGE + 1);
    expect(pages.map(page => page.count)).toEqual([CHART_ROWS_FIRST_PAGE, CHART_ROWS_NEXT_PAGE, 1]);
    expect(pages[2].start).toBe(CHART_ROWS_FIRST_PAGE + CHART_ROWS_NEXT_PAGE);
    expect(splitChartRows(0)).toEqual([{ start: 0, count: 0 }]);
  });

  it("routes a link between two rows on one page, ending in an arrow on the related task", () => {
    const layout = layoutRoadmapChart([
      { id: "a", bar: bar(0.5), dependencyLinks: [{ relatedId: "b" }] },
      { id: "b", bar: bar(0.1) },
    ]);
    expect(layout.undrawn).toBe(0);
    expect(layout.pages[0].lines).toHaveLength(1);
    expect(layout.pages[0].lines[0].arrowPoints).toHaveLength(3);
  });

  it("ignores links to tasks that are not in the export, self links and duplicates", () => {
    const layout = layoutRoadmapChart([
      { id: "a", bar: bar(0.1), dependencyLinks: [{ relatedId: "zzz" }, { relatedId: "a" }, { relatedId: "b" }, { relatedId: "b" }] },
      { id: "b", bar: bar(0.5) },
    ]);
    expect(layout.pages[0].lines).toHaveLength(1);
  });

  it("counts a link whose task has no dates instead of drawing it", () => {
    const layout = layoutRoadmapChart([
      { id: "a", bar: bar(0.1), dependencyLinks: [{ relatedId: "b" }] },
      { id: "b", bar: null },
    ]);
    expect(layout.undrawn).toBe(1);
    expect(layout.pages[0].lines).toHaveLength(0);
  });

  it("draws a stub on each page for a link that crosses a page break", () => {
    const rows = Array.from({ length: CHART_ROWS_FIRST_PAGE + 2 }, (_, i) => ({
      id: `r${i}`,
      bar: bar(0.1 + (i % 5) * 0.1),
      dependencyLinks: i === 0 ? [{ relatedId: `r${CHART_ROWS_FIRST_PAGE + 1}` }] : undefined,
    }));
    const layout = layoutRoadmapChart(rows);
    expect(layout.pages).toHaveLength(2);
    expect(layout.pages[0].lines).toHaveLength(1);
    expect(layout.pages[1].lines).toHaveLength(1);
    expect(layout.pages[0].lines[0].arrowPoints).toHaveLength(0);
    expect(layout.pages[1].lines[0].arrowPoints).toHaveLength(3);
  });

  it("stops drawing at the line limit and counts the rest", () => {
    const total = CHART_MAX_LINES + 5;
    const rows = [
      { id: "src", bar: bar(0.1), dependencyLinks: Array.from({ length: total }, (_, i) => ({ relatedId: `t${i}` })) },
      ...Array.from({ length: total }, (_, i) => ({ id: `t${i}`, bar: bar(0.5) })),
    ];
    const layout = layoutRoadmapChart(rows);
    expect(layout.pages.reduce((sum, page) => sum + page.lines.length, 0)).toBeGreaterThan(0);
    expect(layout.undrawn).toBe(5);
  });
});
