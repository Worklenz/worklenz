import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import { Flex, Table, Typography, TableProps } from '@/shared/antd-imports';
import { useEffect, useState } from 'react';
import { colors } from '@/styles/colors';
import { simpleDateFormat } from '@/utils/simpleDateFormat';
import { useAppSelector } from '@/hooks/useAppSelector';
import { IInsightTasks } from '@/types/project/projectInsights.types';
import { projectInsightsApiService } from '@/api/projects/insights/project-insights.api.service';
import { useTranslation } from 'react-i18next';
import { decodeHtmlEntities } from '@/utils/html-entities';

const OverdueTasksTable = ({
  projectId,
  includeArchivedTasks,
}: {
  projectId: string;
  includeArchivedTasks: boolean;
}) => {
  const [overdueTaskList, setOverdueTaskList] = useState<IInsightTasks[]>([]);
  const [loading, setLoading] = useState(true);
  const { refreshTimestamp } = useAppSelector(state => state.projectReducer);
  const { t } = useTranslation('project-view-insights');

  const getOverdueTasks = async () => {
    setLoading(true);
    try {
      const res = await projectInsightsApiService.getOverdueTasks(projectId, includeArchivedTasks);
      if (res.done) {
        setOverdueTaskList(res.body);
      }
    } catch (error) {
      console.error('Error fetching overdue tasks:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    getOverdueTasks();
  }, [projectId, includeArchivedTasks, refreshTimestamp]);

  // table columns
  const columns: TableProps['columns'] = [
    {
      key: 'name',
      title: t('common.name', { defaultValue: 'Name' }),
      render: (_: any, record: IInsightTasks) => <Typography.Text>{decodeHtmlEntities(record.name)}</Typography.Text>,
    },
    {
      key: 'status',
      title: t('common.status', { defaultValue: 'Status' }),
      render: (_: any, record: IInsightTasks) => (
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
      render: (_: any, record: IInsightTasks) => (
        <Typography.Text>
          {record.end_date ? simpleDateFormat(record.end_date) : t('common.na', { defaultValue: 'N/A' })}
        </Typography.Text>
      ),
    },
    {
      key: 'daysOverdue',
      title: t('tasksTable.daysOverdue', { defaultValue: 'Days overdue' }),
      render: (_: any, record: IInsightTasks) => <Typography.Text>{record.days_overdue}</Typography.Text>,
    },
  ];

  return (
    <Table
      className="custom-two-colors-row-table"
      dataSource={overdueTaskList}
      columns={columns}
      // rowKey={record => record.taskId}
      rowKey={record => record.id}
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

export default OverdueTasksTable;
