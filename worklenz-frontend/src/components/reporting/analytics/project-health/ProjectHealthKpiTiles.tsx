import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ProjectHealthKpis } from '@/types/reporting/analytics-project-health.types';
import { AnalyticsKpiTiles } from '../AnalyticsKpiTiles';
import { PROJECT_HEALTH_TONE_COLORS } from './project-health-colors';

interface ProjectHealthKpiTilesProps {
  kpis: ProjectHealthKpis;
}

export const ProjectHealthKpiTiles: React.FC<ProjectHealthKpiTilesProps> = ({ kpis }) => {
  const { t } = useTranslation('reporting-analytics');

  const tiles = [
    {
      key: 'on_track',
      label: t('statOnTrack', { defaultValue: 'On track' }),
      value: String(kpis.on_track),
      sub: t('statProjects', { defaultValue: 'projects' }),
      tone: PROJECT_HEALTH_TONE_COLORS.on_track,
      tooltip: t('phCalcOnTrack', {
        defaultValue:
          'Count of selected projects whose health is set to Good in project settings.',
      }),
    },
    {
      key: 'at_risk',
      label: t('statAtRisk', { defaultValue: 'At risk' }),
      value: String(kpis.at_risk),
      sub: t('statProjects', { defaultValue: 'projects' }),
      tone: PROJECT_HEALTH_TONE_COLORS.at_risk,
      tooltip: t('phCalcAtRisk', {
        defaultValue:
          'Count of selected projects whose health is set to At Risk in project settings.',
      }),
    },
    {
      key: 'off_track',
      label: t('statOffTrack', { defaultValue: 'Off track' }),
      value: String(kpis.off_track),
      sub: t('statProjects', { defaultValue: 'projects' }),
      tone: PROJECT_HEALTH_TONE_COLORS.off_track,
      tooltip: t('phCalcOffTrack', {
        defaultValue:
          'Count of selected projects whose health is set to Needs Attention in project settings.',
      }),
    },
    {
      key: 'overdue',
      label: t('statOverdueTasks', { defaultValue: 'Overdue tasks' }),
      value: String(kpis.overdue_tasks),
      sub: t('statAcrossSelection', { defaultValue: 'across selection' }),
      tone: PROJECT_HEALTH_TONE_COLORS.off_track,
      tooltip: t('phCalcOverdueTasks', {
        defaultValue:
          'Sum of incomplete, non-archived tasks past their due date across all selected projects.',
      }),
    },
  ];

  return <AnalyticsKpiTiles tiles={tiles} />;
};
