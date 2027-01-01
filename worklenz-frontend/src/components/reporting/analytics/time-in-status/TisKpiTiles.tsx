import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TimeInStatusSeriesResponse } from '@/types/reporting/analytics-time-in-status.types';
import { CHART_COLORS, CHART_PALETTE } from '@/utils/chart-palette';
import { AnalyticsKpiTiles } from '../AnalyticsKpiTiles';

interface TisKpiTilesProps {
  summary: TimeInStatusSeriesResponse['summary'];
}

export const TisKpiTiles: React.FC<TisKpiTilesProps> = ({ summary }) => {
  const { t } = useTranslation('reporting-analytics');

  const tiles = [
    {
      key: 'issues',
      label: t('tisKpiIssues', { defaultValue: 'Issues' }),
      value: summary.issue_count,
      tone: CHART_PALETTE[0],
      tooltip: t('tisCalcIssues', {
        defaultValue: 'Number of tasks with status history included in this report.',
      }),
    },
    {
      key: 'visits',
      label: t('tisKpiVisits', { defaultValue: 'Status visits' }),
      value: summary.status_visit_count,
      tone: CHART_PALETTE[2],
      tooltip: t('tisCalcVisits', {
        defaultValue: 'Total times tasks entered a status (one task can visit multiple statuses).',
      }),
    },
    {
      key: 'cycle',
      label: t('tisKpiAvgCycle', { defaultValue: 'Avg cycle (sum of avgs)' }),
      value: (
        <>
          {(summary.avg_cycle_days ?? 0).toFixed(2)}{' '}
          <small>{t('cfdKpiDaysSub', { defaultValue: 'days' })}</small>
        </>
      ),
      tone: CHART_PALETTE[3],
      tooltip: t('tisCalcAvgCycle', {
        defaultValue:
          'Sum of average days spent in each status, an estimate of overall cycle time.',
      }),
    },
    {
      key: 'outliers',
      label: t('tisKpiOutliers', { defaultValue: 'Outliers' }),
      value: summary.outlier_count,
      tone: summary.outlier_count > 0 ? CHART_COLORS.bad : undefined,
      tooltip: t('tisCalcOutliers', {
        defaultValue:
          'Tasks whose time in a status is unusually high compared with peers (statistical outliers).',
      }),
    },
  ];

  return <AnalyticsKpiTiles tiles={tiles} />;
};
