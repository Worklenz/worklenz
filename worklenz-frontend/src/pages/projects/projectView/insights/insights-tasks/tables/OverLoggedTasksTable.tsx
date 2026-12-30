import { Avatar, Button, Flex, Table, Typography, TableProps } from '@/shared/antd-imports';
import { useState, useEffect } from 'react';
import { colors } from '@/styles/colors';
import { PlusOutlined } from '@/shared/antd-imports';
import { IInsightTasks } from '@/types/project/projectInsights.types';
import logger from '@/utils/errorLogger';
import { projectInsightsApiService } from '@/api/projects/insights/project-insights.api.service';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useTranslation } from 'react-i18next';
import { decodeHtmlEntities } from '@/utils/html-entities';

const OverLoggedTasksTable = ({
  projectId,
  includeArchivedTasks,
}: {
  projectId: string;
  includeArchivedTasks: boolean;
}) => {

  const [overLoggedTaskList, setOverLoggedTaskList] = useState<IInsightTasks[]>([]);
  const [loading, setLoading] = useState(true);
  const { refreshTimestamp } = useAppSelector(state => state.projectReducer);
  const { t } = useTranslation('project-view-insights');
  const showAll = useAppSelector(state => state.approvedOnlyReducer.showAll);

  const getOverLoggedTasks = async () => {
    try {
      setLoading(true);
      const res = await projectInsightsApiService.getOverloggedTasks(
        projectId,
        includeArchivedTasks,
        showAll
      );
      if (res.done) {
        setOverLoggedTaskList(res.body);
      }
    } catch (error) {
      logger.error('Error fetching over logged tasks', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    getOverLoggedTasks();
  }, [projectId, includeArchivedTasks, refreshTimestamp, showAll]);

  // table columns
  const columns: TableProps['columns'] = [
    {
      key: 'name',
      title: t('common.name', { defaultValue: 'Name' }),
      render: (record: IInsightTasks) => <Typography.Text>{decodeHtmlEntities(record.name)}</Typography.Text>,
    },
    {
      key: 'status',
      title: t('common.status', { defaultValue: 'Status' }),
      render: (record: IInsightTasks) => (
        <Flex
          gap={4}
          style={{
            width: 'fit-content',
            borderRadius: 24,
            paddingInline: 6,
            backgroundColor: record.status_color,
            color: colors.darkGray,
            cursor: 'pointer',
          }}
        >
          <Typography.Text
            ellipsis={{ expanded: false }}
            style={{
              color: colors.darkGray,
              fontSize: 13,
            }}
          >
            {record.status_name}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      key: 'members',
      title: t('tasksTable.members', { defaultValue: 'Members' }),
      render: (record: IInsightTasks) =>
        record.status_name ? (
          <Avatar.Group>
            {/* {record.names.map((member) => (
              <CustomAvatar avatarName={member.memberName} size={26} />
            ))} */}
          </Avatar.Group>
        ) : (
          <Button
            disabled
            type="dashed"
            shape="circle"
            size="small"
            icon={
              <PlusOutlined
                style={{
                  fontSize: 12,
                  width: 22,
                  height: 22,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              />
            }
          />
        ),
    },
    {
      key: 'overLoggedTime',
      title: t('tasksTable.overLoggedTime', { defaultValue: 'Over Logged Time' }),
      render: (_, record: IInsightTasks) => (
        <Typography.Text>{record.overlogged_time_string}</Typography.Text>
      ),
    },
  ];

  return (
    <Table
      className="custom-two-colors-row-table"
      dataSource={overLoggedTaskList}
      columns={columns}
      rowKey={record => record.taskId}
      pagination={{
        showSizeChanger: false,
        defaultPageSize: 10,
      }}
      loading={loading}
      onRow={record => {
        return {
          style: {
            cursor: 'pointer',
            height: 36,
          },
        };
      }}
    />
  );
};

export default OverLoggedTasksTable;
