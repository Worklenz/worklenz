import React from 'react';
import { useTranslation } from 'react-i18next';
import type { PlannedVsActualMilestonesKpis } from '@/types/reporting/analytics-planned-vs-actual-milestones.types';
import { AnalyticsKpiTiles } from '../AnalyticsKpiTiles';

interface PvaMilestonesKpiTilesProps {
  kpis: PlannedVsActualMilestonesKpis;
}

const TONES = {
  neutral: '#7a4fd6',
  warn: '#e09a17',
  ok: '#2b9a66',
  slip: '#e97a1f',
} as const;

export const PvaMilestonesKpiTiles: React.FC<PvaMilestonesKpiTilesProps> = ({ kpis }) => {
  const { t } = useTranslation('reporting-analytics');

  const tiles = [
    {
      key: 'milestones',
      label: t('pvaMsStatMilestones', { defaultValue: 'Milestones' }),
      value: String(kpis.milestones),
      sub: t('statAcrossSelection', { defaultValue: 'across selection' }),
      tone: TONES.neutral,
      tooltip: t('pvaMsCalcMilestones', {
        defaultValue: 'Count of milestones in the selected project(s).',
      }),
    },
    {
      key: 'late',
      label: t('pvaMsStatLate', { defaultValue: 'Late' }),
      value: String(kpis.late),
      sub: t('pvaMsStatLateSub', { defaultValue: 'past planned date' }),
      tone: TONES.warn,
      tooltip: t('pvaMsCalcLate', {
        defaultValue:
          'Milestones whose actual end (or today if still open) is after the planned date.',
      }),
    },
    {
      key: 'on_time',
      label: t('pvaMsStatOnTime', { defaultValue: 'On time' }),
      value: String(kpis.on_time),
      sub: t('pvaMsStatOnTimeSub', { defaultValue: 'on or ahead of plan' }),
      tone: TONES.ok,
      tooltip: t('pvaMsCalcOnTime', {
        defaultValue:
          'Milestones completed on or before the planned date (or still on track if not due).',
      }),
    },
    {
      key: 'avg_slip',
      label: t('pvaMsStatAvgSlip', { defaultValue: 'Avg slip' }),
      value: t('pvaMsSlipDays', {
        defaultValue: '{{days}}d',
        days: kpis.avg_slip_days,
      }),
      sub: t('pvaMsVsPlannedDates', { defaultValue: 'vs planned dates' }),
      tone: TONES.slip,
      tooltip: t('pvaMsCalcAvgSlip', {
        defaultValue:
          'Average days late vs planned dates across milestones (positive = behind plan).',
      }),
    },
  ];

  return <AnalyticsKpiTiles tiles={tiles} />;
};
