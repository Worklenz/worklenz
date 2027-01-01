import { CHART_BAR, CHART_COLORS, CHART_TOOLTIP, getChartLegendLabels } from '@/utils/chart-palette';
import { useAppSelector } from '@/hooks/useAppSelector';
import { getChartAxis } from '@/utils/chart-axis';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar } from 'react-chartjs-2';
import {
  BarElement,
  CategoryScale,
  Chart,
  Legend,
  LinearScale,
  Tooltip as ChartTooltip,
} from 'chart.js';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Row,
  Typography,
} from '@/shared/antd-imports';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import {
  financeOverviewApiService,
  IFinanceForecastsResponse,
} from '@/api/finance-overview/finance-overview.api.service';
import { fmtMoney } from './finance-report-utils';
import { useFinanceReportFetch } from './useFinanceReportFetch';

Chart.register(CategoryScale, LinearScale, BarElement, ChartTooltip, Legend);

const { Text, Title } = Typography;

const EMPTY_SUMMARY: IFinanceForecastsResponse['summary'] = {
  projected_revenue: 0,
  projected_profit: 0,
  revenue_delta_pct: null,
  profit_delta_pct: null,
  has_revenue: false,
};

export const FinanceForecastsPage = () => {
  const { t } = useTranslation('finance-reports');
  const isDark = useAppSelector(state => state.themeReducer.mode === 'dark');
  const axis = useMemo(() => getChartAxis(isDark), [isDark]);
  useDocumentTitle(t('forecasts.pageTitle', { defaultValue: 'Forecasts' }));

  const { data, loading, error, refetch } = useFinanceReportFetch(
    () => financeOverviewApiService.getForecasts(),
    []
  );

  const summary = data?.summary ?? EMPTY_SUMMARY;
  const chart = data?.chart ?? [];
  const formatDelta = (value: number) => `${value > 0 ? '+' : ''}${value}`;
  const hasDelta = (value: number | null): value is number => value !== null;

  const chartData = useMemo(
    () => ({
      labels: chart.map(point => point.month_label),
      datasets: [
        {
          label: t('forecasts.legend.revenue', { defaultValue: 'Revenue' }),
          data: chart.map(point => point.revenue),
          backgroundColor: chart.map(point => (point.projected ? `${CHART_COLORS.actual}55` : CHART_COLORS.actual)),
          ...CHART_BAR,
        },
        {
          label: t('forecasts.legend.profit', { defaultValue: 'Profit' }),
          data: chart.map(point => point.profit),
          backgroundColor: chart.map(point => (point.projected ? `${CHART_COLORS.second}55` : CHART_COLORS.second)),
          ...CHART_BAR,
        },
      ],
    }),
    [chart, t]
  );

  const chartOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: true, align: 'end' as const, labels: getChartLegendLabels(axis.text) }, tooltip: CHART_TOOLTIP, datalabels: { display: false } },
      scales: {
        x: { ticks: { color: axis.text, font: axis.font }, grid: { display: false } },
        y: { ticks: { color: axis.text, font: axis.font }, grid: { color: axis.grid }, border: { display: false } },
      },
    }),
    [axis]
  );

  return (
    <Flex vertical gap={16}>
      <div>
        <h1 className="wl-page-title">
          {t('forecasts.pageTitle', { defaultValue: 'Forecasts' })}
        </h1>
        <p className="wl-page-subtitle">
          {t('forecasts.pageSubTitle', {
            defaultValue: 'Next three months from a linear trend of recent invoiced revenue and cost.',
          })}
        </p>
      </div>

      {error && (
        <Alert
          type="error"
          showIcon
          message={t('loadError', { defaultValue: 'Could not load this report. Try again.' })}
          action={
            <Button size="small" onClick={refetch}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      )}

      <Alert
        type="info"
        showIcon
        message={t('forecasts.methodology', {
          defaultValue:
            'Forecast method: linear trend of the previous three months. Not a pipeline-based forecast.',
        })}
      />

      <Row gutter={[12, 12]}>
        <Col xs={24} md={12}>
          <Card className="wl-stat-card" loading={loading}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('forecasts.kpi.projectedRevenue', {
                defaultValue: 'Projected Revenue (Next Month)',
              })}
            </Text>
            <div className="wl-stat-value">
              {fmtMoney(summary.projected_revenue)}
            </div>
            {hasDelta(summary.revenue_delta_pct) ? (
              <Text type={summary.revenue_delta_pct >= 0 ? 'success' : 'danger'} style={{ fontSize: 12 }}>
                {t('forecasts.vsPrevious', {
                  defaultValue: '{{value}}% vs this month',
                  value: formatDelta(summary.revenue_delta_pct),
                })}
              </Text>
            ) : (
              <Text type="secondary">
                {t('forecasts.noRevenueBaseline', { defaultValue: 'No revenue this month to compare' })}
              </Text>
            )}
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card className="wl-stat-card" loading={loading}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('forecasts.kpi.projectedProfit', {
                defaultValue: 'Projected Profit (Next Month)',
              })}
            </Text>
            <div className="wl-stat-value">
              {fmtMoney(summary.projected_profit)}
            </div>
            {hasDelta(summary.profit_delta_pct) ? (
              <Text type={summary.profit_delta_pct >= 0 ? 'success' : 'danger'} style={{ fontSize: 12 }}>
                {t('forecasts.vsPrevious', {
                  defaultValue: '{{value}}% vs this month',
                  value: formatDelta(summary.profit_delta_pct),
                })}
              </Text>
            ) : (
              <Text type="secondary">
                {t('forecasts.noProfitBaseline', { defaultValue: 'No profit this month to compare' })}
              </Text>
            )}
          </Card>
        </Col>
      </Row>

      <Card title={t('forecasts.chartTitle', { defaultValue: '3-Month Revenue Forecast' })}>
        <div style={{ height: 240 }}>
          {chart.length ? (
            <Bar data={chartData} options={chartOptions} />
          ) : (
            <Empty
              description={t('forecasts.empty', {
                defaultValue: 'Not enough history to forecast yet.',
              })}
            />
          )}
        </div>
      </Card>
    </Flex>
  );
};

export default FinanceForecastsPage;
