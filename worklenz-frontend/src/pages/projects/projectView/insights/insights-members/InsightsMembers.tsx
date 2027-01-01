import { Card, Flex } from '@/shared/antd-imports';
import TaskByMembersTable from './tables/TasksByMembers';

import MemberStats from '../member-stats/MemberStats';
import { TFunction } from 'i18next';

const InsightsMembers = ({ t }: { t: TFunction }) => {
  return (
    <Flex vertical gap={16}>
      <MemberStats />

      <Card
        className="custom-insights-card"
        title={
          <span className="wl-section-title">
            {t('members.tasksByMembers')}
          </span>
        }
        style={{ width: '100%' }}
      >
        <TaskByMembersTable />
      </Card>
    </Flex>
  );
};

export default InsightsMembers;
