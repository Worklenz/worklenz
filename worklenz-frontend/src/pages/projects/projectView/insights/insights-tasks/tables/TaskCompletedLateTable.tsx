import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import { Flex, Table, Typography, TableProps } from '@/shared/antd-imports';
import { useEffect, useState } from 'react';
import { colors } from '@/styles/colors';
import { simpleDateFormat } from '@/utils/simpleDateFormat';
import { IInsightTasks } from '@/types/project/projectInsights.types';
import logger from '@/utils/errorLogger';
import { projectInsightsApiService } from '@/api/projects/insights/project-insights.api.service';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useTranslation } from 'react-i18next';
import { decodeHtmlEntities } from '@/utils/html-entities';

const TaskCompletedLateTable = ({
  projectId,
  includeArchivedTasks,
}: {
  projectId: string;
  includeArchivedTasks: boolean;
}) => {
  const [lateCompletedTaskList, setLateCompletedTaskList] = useState<IInsightTasks[]>([]);
  const [loading, setLoading] = useState(true);
  const { refreshTimestamp } = useAppSelector(state => state.projectReducer);
  const { t } = useTranslation('project-view-insights');

  const getLateCompletedTasks = async () => {
    try {
      setLoading(true);
      const res = await projectInsightsApiService.getTasksCompletedLate(
        projectId,
        includeArchivedTasks
      );
      if (res.done) {
        setLateCompletedTaskList(res.body);
      }
    } catch (error) {
      logger.error('Error fetching late completed tasks', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    getLateCompletedTasks();
  }, [projectId, includeArchivedTasks, refreshTimestamp]);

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
          className={SOFT_COLOR_CLASS}
          gap={4}
          style={{
            width: 'fit-content',
            borderRadius: 6,
            paddingInline: 6,
            ...softColorVars(record.status_color),
            cursor: 'pointer',
          }}
        >
          <Typography.Text
            ellipsis={{ expanded: false }}
            style={{
              color: 'inherit',
              fontSize: 13,
            }}
          >
            {record.status_name}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      key: 'dueDate',
      title: t('common.dueDate', { defaultValue: 'End Date' }),
      render: (record: IInsightTasks) => (
        <Typography.Text>{simpleDateFormat(record.end_date || null)}</Typography.Text>
      ),
    },
    {
      key: 'completedDate',
      title: t('tasksTable.completedAt', { defaultValue: 'Completed At' }),
      render: (record: IInsightTasks) => (
        <Typography.Text>{simpleDateFormat(record.completed_at || null)}</Typography.Text>
      ),
    },
  ];

  return (
    <Table
      className="custom-two-colors-row-table"
      dataSource={lateCompletedTaskList}
      columns={columns}
      rowKey={record => record.taskId}
      pagination={{
        showSizeChanger: false,
        defaultPageSize: 10,
      }}
      loading={loading}
      size="small"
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

export default TaskCompletedLateTable;
