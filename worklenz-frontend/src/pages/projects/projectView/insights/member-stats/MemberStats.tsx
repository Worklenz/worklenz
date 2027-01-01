import ProjectStatsCard from '@/components/projects/project-stats-card';
import { useEffect, useState } from 'react';
import { projectInsightsApiService } from '@/api/projects/insights/project-insights.api.service';
import { IProjectMemberStats } from '@/types/project/project-insights.types';
import logger from '@/utils/errorLogger';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useTranslation } from 'react-i18next';

const MemberStats = () => {
  const { includeArchivedTasks, projectId } = useAppSelector(state => state.projectInsightsReducer);
  const { t } = useTranslation('project-view-insights');

  const [memberStats, setMemberStats] = useState<IProjectMemberStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const { refreshTimestamp } = useAppSelector(state => state.projectReducer);

  const fetchMemberStats = async () => {
    setLoadingStats(true);
    try {
      const res = await projectInsightsApiService.getMemberInsightAStats(
        projectId,
        includeArchivedTasks
      );
      if (res.done) {
        setMemberStats(res.body);
      }
    } catch (error) {
      logger.error('Error fetching member stats:', error);
    } finally {
      setLoadingStats(false);
    }
  };

  useEffect(() => {
    fetchMemberStats();
  }, [projectId, includeArchivedTasks, refreshTimestamp]);

  return (
    <div className="wl-stats wl-stats-wide">
      <ProjectStatsCard
        accent="var(--wl-primary)"
        title={t('memberStats.projectMembers', { defaultValue: 'Project Members' })}
        children={memberStats?.total_members_count}
        loading={loadingStats}
      />
      <ProjectStatsCard
        accent="var(--ant-color-error)"
        title={t('memberStats.assigneesWithOverdueTasks', { defaultValue: 'Assignees with overdue tasks' })}
        children={memberStats?.overdue_members}
        loading={loadingStats}
      />
      <ProjectStatsCard
        accent="var(--wl-border-strong)"
        title={t('memberStats.unassignedMembers', { defaultValue: 'Unassigned Members' })}
        children={memberStats?.unassigned_members}
        loading={loadingStats}
      />
    </div>
  );
};

export default MemberStats;
