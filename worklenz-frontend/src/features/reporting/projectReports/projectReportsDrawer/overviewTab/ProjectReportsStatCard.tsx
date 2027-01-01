import { Card, Flex, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { IRPTOverviewProjectTasksStats } from '@/types/reporting/reporting.types';
import { CHART_COLORS } from '@/utils/chart-palette';

const ProjectReportsStatCard = ({
  values,
  loading,
}: {
  values: IRPTOverviewProjectTasksStats;
  loading: boolean;
}) => {
  // localization
  const { t } = useTranslation('reporting-projects-drawer');

  const statItems: StatItem[] = [
    { name: 'completedTasks', tone: CHART_COLORS.good, value: values.completed || 0 },
    { name: 'incompleteTasks', tone: CHART_COLORS.warning, value: values.incompleted || 0 },
    { name: 'overdueTasks', tone: CHART_COLORS.bad, value: values.overdue || 0 },
    { name: 'allocatedHours', tone: CHART_COLORS.planned, value: values.total_allocated || 0 },
    { name: 'loggedHours', tone: CHART_COLORS.actual, value: values.total_logged || 0 },
  ];

  return (
    <Card style={{ width: '100%' }} loading={loading}>
      <Flex vertical>
        {statItems.map(item => (
          <div key={item.name} className="wl-stat-row">
            <span className="wl-stat-dot" style={{ background: item.tone }} />
            <Typography.Text>
              <strong>{item.value}</strong> {t(`${item.name}Text`)}
            </Typography.Text>
          </div>
        ))}
      </Flex>
    </Card>
  );
};

interface StatItem {
  name: string;
  tone: string;
  value: number;
}

export default ProjectReportsStatCard;
