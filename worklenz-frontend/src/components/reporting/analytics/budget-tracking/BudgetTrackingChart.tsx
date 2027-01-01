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
import {
  chartsToPngDataUrl,
  chartsToSvgMarkup,
} from '@/lib/reporting/chart-export';
import { groupByCurrency } from '@/lib/reporting/budget-tracking-currency';
import { shortAnalyticsLabel } from '@/lib/reporting/analytics-display-text';
import { InChartEmptyState } from '../states/ReportStateViews';
import type { BudgetTrackingRow } from '@/types/reporting/analytics-budget-tracking.types';

ChartJS.register(CategoryScale, LinearScale, BarElement, Legend, Tooltip);

export interface BudgetTrackingChartHandle {
  toPngDataUrl: () => string | null;
  toSvgMarkup: () => string | null;
}

interface BudgetTrackingChartProps {
  projects: BudgetTrackingRow[];
}

const BUDGET_COLOR = '#1f65e0';
const SPENT_COLOR = '#d8468f';

const fmtMoney = (value: number, currency = 'USD'): string =>
  `${currency.toUpperCase()} ${new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value)}`;

export const BudgetTrackingChart = forwardRef<
  BudgetTrackingChartHandle,
  BudgetTrackingChartProps
>(({ projects }, ref) => {
  const { t } = useTranslation('reporting-analytics');
  const { token } = theme.useToken();
  const chartTheme = getChartTheme(token);
  const chartRefs = useRef<Array<ChartJS<'bar'> | null>>([]);

  // Show every project passed from the page (selected / latest-20 set),
  // including zero-budget rows so the chart matches the Projects filter.
  const chartProjects = projects;

  // One chart per currency: unconverted amounts must not be compared on one axis.
  const currencyGroups = useMemo(() => groupByCurrency(chartProjects), [chartProjects]);

  useImperativeHandle(ref, () => {
    const charts = () => currencyGroups.map((_, index) => chartRefs.current[index]);
    return {
      toPngDataUrl: () => chartsToPngDataUrl(charts()),
      toSvgMarkup: () =>
        chartsToSvgMarkup(charts(), t('budgetTracking', { defaultValue: 'Budget Tracking' })),
    };
  });

  const panels = useMemo(() => {
    const base = getBaseChartOptions(chartTheme);
    return currencyGroups.map(({ currency, rows }) => {
      const data: ChartData<'bar'> = {
        labels: rows.map(p => shortAnalyticsLabel(p.project_name, 16)),
        datasets: [
          {
            label: t('btLegendBudget', { defaultValue: 'Budget' }),
            data: rows.map(p => p.budget),
            backgroundColor: BUDGET_COLOR,
            borderRadius: 3,
            maxBarThickness: 28,
          },
          {
            label: t('btLegendSpent', { defaultValue: 'Spent' }),
            data: rows.map(p => p.spent),
            backgroundColor: SPENT_COLOR,
            borderRadius: 3,
            maxBarThickness: 28,
          },
        ],
      };
      const options: ChartOptions<'bar'> = {
        ...base,
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          ...base.plugins,
          legend: {
            display: true,
            position: 'bottom',
            labels: {
              color: chartTheme.textColor,
              usePointStyle: true,
              boxWidth: 8,
            },
          },
          tooltip: {
            callbacks: {
              title: items => {
                const index = items[0]?.dataIndex ?? 0;
                // Series names are already decoded by the analytics API.
                return rows[index]?.project_name ?? '';
              },
              label: item => {
                const label = item.dataset.label ?? '';
                return `${label}: ${fmtMoney(Number(item.raw ?? 0), currency)}`;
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
            title: {
              display: true,
              // The currency labels each panel, on screen and in exports.
              text: `${t('btAxisAmount', { defaultValue: 'Amount' })} (${currency})`,
              color: chartTheme.textColor,
            },
          },
        },
      };
      return { currency, data, options };
    });
  }, [currencyGroups, chartTheme, t]);

  if (chartProjects.length === 0) {
    return (
      <InChartEmptyState
        message={t('btChartEmpty', {
          defaultValue: 'No budget data matches these filters.',
        })}
      />
    );
  }

  return (
    <>
      {panels.map((panel, index) => (
        <div key={panel.currency} style={{ height: 360, width: '100%' }}>
          <Chart
            ref={(chart: ChartJS<'bar'> | null | undefined) => {
              chartRefs.current[index] = chart ?? null;
            }}
            type="bar"
            data={panel.data}
            options={panel.options}
          />
        </div>
      ))}
    </>
  );
});

BudgetTrackingChart.displayName = 'BudgetTrackingChart';
