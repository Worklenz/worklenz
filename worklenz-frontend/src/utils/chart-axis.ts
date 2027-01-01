/**
 * Quiet axis colors for chart.js, which draws on a canvas and cannot read CSS variables.
 * The dark values also read well on white, because the PDF export puts the same canvas on a light page.
 */
export const getChartAxis = (isDark: boolean) => ({
  text: isDark ? '#8f95a3' : '#6b6f7a',
  grid: isDark ? 'rgba(143, 149, 163, 0.18)' : '#ebecef',
  /** Gap color between slices, the same as the panel behind the chart. */
  surface: isDark ? '#191b21' : '#ffffff',
  font: { size: 11 },
});
