/**
 * The one set of colors every chart uses.
 *
 * The order matters: neighbours were checked so that people with color blindness can still tell
 * them apart, on the light and on the dark background. Add new series from the start of the list
 * and do not shuffle it.
 */
export const CHART_PALETTE = [
  '#1f65e0',
  '#e97a1f',
  '#12a0a8',
  '#7a4fd6',
  '#d8468f',
  '#c98a08',
  '#2b9a66',
  '#9a6bff',
] as const;

/** Colors by meaning, so "planned" and "actual" look the same in every report. */
export const CHART_COLORS = {
  /** The real value: logged, spent, completed. */
  actual: CHART_PALETTE[0],
  /** What it is compared with: planned, estimated, budget, capacity. */
  planned: '#9aa6bd',
  /** A second real value next to `actual`. */
  second: CHART_PALETTE[1],
  /** State colors, never used for a normal series. */
  good: '#2b9a66',
  warning: '#e09a17',
  bad: '#e5484d',
} as const;

/** Color for the series at this position. Long lists start again from the first color. */
export const getChartColor = (index: number): string =>
  CHART_PALETTE[((index % CHART_PALETTE.length) + CHART_PALETTE.length) % CHART_PALETTE.length];

/** Bar shape shared by every bar chart. */
export const CHART_BAR = {
  borderRadius: 4,
  maxBarThickness: 22,
  categoryPercentage: 0.7,
  barPercentage: 0.86,
} as const;

const CHART_FONT = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

/** Dark rounded tooltip, the same in both themes. */
export const CHART_TOOLTIP = {
  backgroundColor: '#1c1d21',
  titleColor: '#ffffff',
  bodyColor: '#d5d8df',
  footerColor: '#d5d8df',
  cornerRadius: 6,
  padding: 10,
  boxWidth: 8,
  boxHeight: 8,
  boxPadding: 6,
  usePointStyle: true,
  titleFont: { family: CHART_FONT, size: 12, weight: 600 as const },
  bodyFont: { family: CHART_FONT, size: 12 },
  footerFont: { family: CHART_FONT, size: 12, weight: 500 as const },
};

/** Small round legend marks with room between them. */
export const getChartLegendLabels = (color: string) => ({
  color,
  usePointStyle: true,
  pointStyle: 'circle' as const,
  boxWidth: 7,
  boxHeight: 7,
  padding: 16,
  font: { family: CHART_FONT, size: 12 },
});

/** Thin ring with small gaps, the same for every donut. */
export const DONUT_DATASET = { borderWidth: 0, borderRadius: 3, spacing: 2 } as const;

export const DONUT_OPTIONS = { cutout: '74%', animation: { duration: 400 } } as const;
