import React, { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Legend,
  Tooltip,
  type ChartData,
  type ChartOptions,
} from 'chart.js';
import { Chart } from 'react-chartjs-2';
import { useTranslation } from 'react-i18next';
import { theme } from '@/shared/antd-imports';
import {
  getBaseChartOptions,
  getChartTheme,
} from '@/components/projects/reports/report-utils';
import { CHART_BAR, CHART_COLORS } from '@/utils/chart-palette';
import {
  chartToPngDataUrl,
  chartToSvgMarkup,
} from '@/lib/reporting/chart-export';
import { shortAnalyticsLabel } from '@/lib/reporting/analytics-display-text';
import { InChartEmptyState } from '../states/ReportStateViews';
import type { PlannedVsActualTasksRow } from '@/types/reporting/analytics-planned-vs-actual-tasks.types';

ChartJS.register(CategoryScale, LinearScale, BarElement, Legend, Tooltip);

export interface PvaTasksChartHandle {
  toPngDataUrl: () => string | null;
  toSvgMarkup: () => string | null;
}

interface PvaTasksChartProps {
  projects: PlannedVsActualTasksRow[];
}


export const PvaTasksChart = forwardRef<PvaTasksChartHandle, PvaTasksChartProps>(
  ({ projects }, ref) => {
    const { t } = useTranslation('reporting-analytics');
    const { token } = theme.useToken();
    const chartTheme = getChartTheme(token);
    const chartRef = useRef<ChartJS<'bar'>>(null);

    useImperativeHandle(ref, () => ({
      toPngDataUrl: () => chartToPngDataUrl(chartRef.current),
      toSvgMarkup: () =>
        chartToSvgMarkup(
          chartRef.current,
          t('plannedVsActualTasks', { defaultValue: 'Planned vs Actual: Tasks' })
        ),
    }));

    const chartData = useMemo((): ChartData<'bar'> => {
      return {
        labels: projects.map(p => shortAnalyticsLabel(p.project_name)),
        datasets: [
          {
            label: t('pvaTasksLegendPlanned', { defaultValue: 'Planned' }),
            data: projects.map(p => p.planned),
            backgroundColor: CHART_COLORS.planned,
            ...CHART_BAR,
          },
          {
            label: t('pvaTasksLegendCompleted', { defaultValue: 'Completed' }),
            data: projects.map(p => p.completed),
            backgroundColor: CHART_COLORS.actual,
            ...CHART_BAR,
          },
          {
            label: t('pvaTasksLegendOverdue', { defaultValue: 'Overdue' }),
            data: projects.map(p => p.overdue),
            backgroundColor: CHART_COLORS.second,
            ...CHART_BAR,
          },
        ],
      };
    }, [projects, t]);

    const options = useMemo((): ChartOptions<'bar'> => {
      const base = getBaseChartOptions(chartTheme);
      return {
        ...base,
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          ...base.plugins,
          legend: { ...base.plugins.legend, display: true },
          tooltip: {
            ...base.plugins.tooltip,
            callbacks: {
              title: items => {
                const index = items[0]?.dataIndex ?? 0;
                // Series names are already decoded by the analytics API.
                return projects[index]?.project_name ?? '';
              },
              label: item => {
                const label = item.dataset.label ?? '';
                const value = Number(item.raw ?? 0);
                return `${label}: ${value}`;
              },
            },
          },
        },
        scales: {
          x: {
            ...base.scales?.x,
            stacked: false,
            ticks: {
              ...base.scales?.x?.ticks,
              maxRotation: 45,
              minRotation: 0,
            },
          },
          y: {
            ...base.scales?.y,
            beginAtZero: true,
            ticks: {
              ...base.scales?.y?.ticks,
              precision: 0,
            },
          },
        },
      };
    }, [chartTheme, projects]);

    if (projects.length === 0) {
      return (
        <InChartEmptyState
          message={t('pvaTasksChartEmpty', {
            defaultValue: 'No projects match these filters.',
          })}
        />
      );
    }

    return (
      <div style={{ height: 360, width: '100%' }}>
        <Chart ref={chartRef} type="bar" data={chartData} options={options} />
      </div>
    );
  }
);

PvaTasksChart.displayName = 'PvaTasksChart';
