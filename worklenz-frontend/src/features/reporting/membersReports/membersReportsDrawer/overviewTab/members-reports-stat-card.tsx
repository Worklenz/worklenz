import { Card, Flex } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import {
  setMemberReportingDrawerActiveTab,
  toggleMembersOverviewTasksStatsDrawer,
  toggleMembersOverviewProjectsStatsDrawer,
  setSelectedStatType,
} from '../../membersReportsSlice';
import { CHART_COLORS, CHART_PALETTE } from '@/utils/chart-palette';
import { IRPTOverviewMemberStats } from '@/types/reporting/reporting.types';

interface StatCardProps {
  statsModel: IRPTOverviewMemberStats | undefined;
  loading: boolean;
}

const MembersReportsStatCard = ({ statsModel, loading }: StatCardProps) => {
  // localization
  const { t } = useTranslation('reporting-members-drawer');

  const dispatch = useAppDispatch();

  // function to handle members overview tasks stat drawer open
  const handleMembersOverviewTasksStatsDrawerToggle = (statType?: 'total_tasks' | 'assigned' | 'completed' | 'ongoing' | 'overdue') => {
    if (statType) {
      // Store the selected stat type and navigate to Tasks tab
      dispatch(setSelectedStatType(statType));
      dispatch(setMemberReportingDrawerActiveTab('tasks'));
    }
  };

  // function to handle members overview projects stat drawer open
  const handleMembersOverviewProjectsStatsDrawerToggle = () => {
    dispatch(toggleMembersOverviewProjectsStatsDrawer());
  };

  // fuction to handle tab change
  const handleNavigateTimeLogsTab = () => {
    dispatch(setMemberReportingDrawerActiveTab('timeLogs'));
  };

  type StatItemsType = {
    name: string;
    tone: string;
    value: string;
    onClick: () => void;
  };

  // stat items array
  const statItems: StatItemsType[] = [
    {
      name: 'projects',
      tone: CHART_PALETTE[3],
      value: statsModel?.projects.toString() || '0',
      onClick: handleMembersOverviewProjectsStatsDrawerToggle,
    },
    {
      name: 'totalTasks',
      tone: CHART_COLORS.planned,
      value: statsModel?.total_tasks.toString() || '0',
      onClick: () => handleMembersOverviewTasksStatsDrawerToggle('total_tasks'),
    },
    {
      name: 'assignedTasks',
      tone: CHART_PALETTE[2],
      value: statsModel?.assigned.toString() || '0',
      onClick: () => handleMembersOverviewTasksStatsDrawerToggle('assigned'),
    },
    {
      name: 'completedTasks',
      tone: CHART_COLORS.good,
      value: statsModel?.completed.toString() || '0',
      onClick: () => handleMembersOverviewTasksStatsDrawerToggle('completed'),
    },
    {
      name: 'ongoingTasks',
      tone: CHART_COLORS.actual,
      value: statsModel?.ongoing.toString() || '0',
      onClick: () => handleMembersOverviewTasksStatsDrawerToggle('ongoing'),
    },
    {
      name: 'overdueTasks',
      tone: CHART_COLORS.bad,
      value: statsModel?.overdue.toString() || '0',
      onClick: () => handleMembersOverviewTasksStatsDrawerToggle('overdue'),
    },
    {
      name: 'loggedHours',
      tone: CHART_COLORS.actual,
      value: statsModel?.total_logged.toString() || '0',
      onClick: handleNavigateTimeLogsTab,
    },
  ];

  return (
    <Card style={{ width: '100%' }} loading={loading}>
      <Flex vertical>
        {statItems.map(item => (
          <button
            key={item.name}
            type="button"
            className="wl-stat-row wl-stat-row-button"
            onClick={item.onClick}
          >
            <span className="wl-stat-dot" style={{ background: item.tone }} />
            <span>
              <strong>{item.value}</strong> {t(`${item.name}Text`)}
            </span>
          </button>
        ))}
      </Flex>
    </Card>
  );
};

export default MembersReportsStatCard;
