import { Button, Card, Flex, Tooltip } from '@/shared/antd-imports';
import { InfoCircleOutlined } from '@/shared/antd-imports';
import { colors } from '@/styles/colors';
import OverdueTasksTable from './tables/OverdueTasksTable';
import OverLoggedTasksTable from './tables/OverLoggedTasksTable';
import TaskCompletedEarlyTable from './tables/TaskCompletedEarlyTable';
import TaskCompletedLateTable from './tables/TaskCompletedLateTable';
import ProjectStats from '../project-stats/ProjectStats';
import { TFunction } from 'i18next';
import { useAppSelector } from '@/hooks/useAppSelector';

const InsightsTasks = ({ t }: { t: TFunction }) => {
  const { includeArchivedTasks, projectId } = useAppSelector(state => state.projectInsightsReducer);

  return (
    <Flex vertical gap={16}>
      <ProjectStats t={t} />

      <Flex gap={16} className="grid lg:grid-cols-2">
        <Card
          className="custom-insights-card"
          title={
            <span className="wl-section-title">
              {t('tasks.overdueTasks')}
              <Tooltip title={t('tasks.overdueTasksTooltip')}>
                <InfoCircleOutlined className="wl-info" />
              </Tooltip>
            </span>
          }
         
          style={{ width: '100%' }}
        >
          <OverdueTasksTable projectId={projectId} includeArchivedTasks={includeArchivedTasks} />
        </Card>

        <Card
          className="custom-insights-card"
          title={
            <span className="wl-section-title">
              {t('tasks.overLoggedTasks')}
              <Tooltip title={t('tasks.overLoggedTasksTooltip')}>
                <InfoCircleOutlined className="wl-info" />
              </Tooltip>
            </span>
          }
         
          style={{ width: '100%' }}
        >
          <OverLoggedTasksTable {...{ projectId, includeArchivedTasks }} />
        </Card>

        <Card
          className="custom-insights-card"
          title={
            <span className="wl-section-title">
              {t('tasks.tasksCompletedEarly')}
            </span>
          }
          
          style={{ width: '100%' }}
        >
          <TaskCompletedEarlyTable
            projectId={projectId}
            includeArchivedTasks={includeArchivedTasks}
          />
        </Card>

        <Card
          className="custom-insights-card"
          title={
            <span className="wl-section-title">
              {t('tasks.tasksCompletedLate')}
            </span>
          }
  
          style={{ width: '100%' }}
        >
          <TaskCompletedLateTable
            projectId={projectId}
            includeArchivedTasks={includeArchivedTasks}
          />
        </Card>
      </Flex>
    </Flex>
  );
};

export default InsightsTasks;
