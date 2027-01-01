import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/hooks/useAppSelector';
import { CHART_COLORS, CHART_PALETTE } from '@/utils/chart-palette';

const AllTasksStatsCards = () => {
  const { t } = useTranslation('reporting-all-tasks');
  const { stats, isLoading } = useAppSelector(state => state.allTasksReportsReducer);

  const statsConfig = [
    {
      key: 'total',
      title: t('totalTasks', { defaultValue: 'Total Tasks' }),
      value: stats.totalTasks,
    },
    {
      key: 'completed',
      title: t('completedTasks', { defaultValue: 'Completed' }),
      value: stats.completedTasks,
      tone: CHART_COLORS.good,
    },
    {
      key: 'inProgress',
      title: t('inProgressTasks', { defaultValue: 'In Progress' }),
      value: stats.inProgressTasks,
      tone: CHART_PALETTE[0],
    },
    {
      key: 'overdue',
      title: t('overdueTasks', { defaultValue: 'Overdue' }),
      value: stats.overdueTasks,
      tone: CHART_COLORS.bad,
    },
    {
      key: 'unassigned',
      title: t('unassignedTasks', { defaultValue: 'Unassigned' }),
      value: stats.unassignedTasks,
      tone: CHART_COLORS.warning,
    },
    {
      key: 'dueThisWeek',
      title: t('dueThisWeekTasks', { defaultValue: 'Due This Week' }),
      value: stats.dueThisWeek,
      tone: CHART_PALETTE[3],
    },
  ];

  return (
    <div className="wl-stats" aria-busy={isLoading}>
      {statsConfig.map(stat => (
        <div key={stat.key} className="wl-stat">
          <div
            className="wl-stat-label"
            style={{ '--wl-stat-accent': stat.tone } as React.CSSProperties}
          >
            {stat.title}
          </div>
          <div className="wl-stat-value">
            {isLoading ? (
              <span className="wl-skeleton wl-stat-skeleton" />
            ) : (
              (stat.value ?? 0).toLocaleString()
            )}
          </div>
        </div>
      ))}
    </div>
  );
};

export default AllTasksStatsCards;
