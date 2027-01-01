import { getChartAxis } from '@/utils/chart-axis';
import { CHART_TOOLTIP } from '@/utils/chart-palette';

/** Bar shape for the time sheet charts, where every row is one member or one project. */
export const HOURS_BAR = {
  borderRadius: 4,
  maxBarThickness: 16,
  barPercentage: 0.8,
  categoryPercentage: 0.9,
} as const;

/** Value text right after the end of the bar, so it never sits on top of a color. */
export const getHoursLabels = (isDark: boolean) => {
  const axis = getChartAxis(isDark);
  return {
    display: true,
    color: axis.text,
    anchor: 'end' as const,
    align: 'end' as const,
    offset: 4,
    font: axis.font,
  };
};

/** Room on the right for the value text of the longest bar. */
export const HOURS_LAYOUT = { padding: { right: 110 } } as const;

export const getHoursScales = (isDark: boolean, xTitle: string) => {
  const axis = getChartAxis(isDark);
  return {
    x: {
      beginAtZero: true,
      title: {
        display: true,
        text: xTitle,
        align: 'end' as const,
        color: axis.text,
        font: axis.font,
      },
      ticks: { color: axis.text, font: axis.font },
      grid: { color: axis.grid, lineWidth: 1 },
      border: { display: false },
    },
    y: {
      ticks: { color: axis.text, font: { size: 12 } },
      grid: { display: false },
      border: { color: axis.grid },
    },
  };
};

export const HOURS_TOOLTIP = { ...CHART_TOOLTIP, displayColors: false } as const;
