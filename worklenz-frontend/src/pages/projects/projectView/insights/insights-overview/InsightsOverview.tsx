import { Button, Card, Flex } from '@/shared/antd-imports';
import { useNavigate } from 'react-router-dom';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { setSort } from '@/features/task-management/task-management.slice';
import StatusOverview from './graphs/StatusOverview';
import PriorityOverview from './graphs/PriorityOverview';
import LastUpdatedTasks from './tables/LastUpdatedTasks';
import ProjectDeadline from './tables/ProjectDeadline';
import ProjectStats from '../project-stats/ProjectStats';
import { TFunction } from 'i18next';
import './insights-overview.css';

const InsightsOverview = ({ t }: { t: TFunction }) => {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { projectId } = useAppSelector(state => state.projectInsightsReducer);

  const handleSeeAllLastUpdated = () => {
    dispatch(setSort({ field: 'updated_at', order: 'DESC' }));
    navigate(
      `/worklenz/projects/${projectId}?pinned_tab=tasks-list&sort_field=updated_at&sort_order=DESC`
    );
  };

  return (
    <div
      data-insights-scroll-container
      className="wl-insights-scroll overflow-y-auto overflow-x-hidden"
    >
      <Flex vertical gap={16} className="pb-4">
        <ProjectStats t={t} />
        <Flex gap={16} className="grid md:grid-cols-2">
          <Card
            className="custom-insights-card"
            title={
              <span className="wl-section-title">
                {t('overview.statusOverview')}
              </span>
            }
            style={{ width: '100%' }}
          >
            <StatusOverview />
          </Card>
          <Card
            className="custom-insights-card"
            title={
              <span className="wl-section-title">
                {t('overview.priorityOverview')}
              </span>
            }
            style={{ width: '100%' }}
          >
            <PriorityOverview />
          </Card>
        </Flex>
        <Flex gap={16} className="grid lg:grid-cols-2">
          <Card
            className="custom-insights-card"
            title={
              <span className="wl-section-title">
                {t('overview.lastUpdatedTasks')}
              </span>
            }
            extra={
              <Button type="text" size="small" onClick={handleSeeAllLastUpdated}>
                {t('common.seeAll')}
              </Button>
            }
            style={{ width: '100%' }}
          >
            <LastUpdatedTasks />
          </Card>
          <ProjectDeadline />
        </Flex>
      </Flex>
    </div>
  );
};

export default InsightsOverview;
