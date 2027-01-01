import { SOFT_COLOR_CLASS, softColorVars } from '@/utils/soft-color';
import React, { useEffect, useMemo, useState } from 'react';
import { Flex, Tooltip, Typography } from '@/shared/antd-imports';

import { projectInsightsApiService } from '@/api/projects/insights/project-insights.api.service';
import { useAppSelector } from '@/hooks/useAppSelector';
import { IInsightTasks } from '@/types/project/projectInsights.types';
import { colors } from '@/styles/colors';
import { simpleDateFormat } from '@/utils/simpleDateFormat';
import { themeWiseColor } from '@/utils/themeWiseColor';
import { useTranslation } from 'react-i18next';
import { decodeHtmlEntities } from '@/utils/html-entities';

interface AssignedTasksListTableProps {
  memberId: string;
  projectId: string;
  archived: boolean;
}

const AssignedTasksListTable: React.FC<AssignedTasksListTableProps> = ({
  memberId,
  projectId,
  archived,
}) => {
  const [memberTasks, setMemberTasks] = useState<IInsightTasks[]>([]);
  const [loading, setLoading] = useState(true);
  const { t } = useTranslation('project-view-insights');

  const themeMode = useAppSelector(state => state.themeReducer.mode);

  const columnsList = useMemo(
    () => [
      { key: 'name', columnHeader: t('common.name', { defaultValue: 'Name' }), width: 280 },
      { key: 'status', columnHeader: t('common.status', { defaultValue: 'Status' }), width: 100 },
      { key: 'dueDate', columnHeader: t('common.dueDate', { defaultValue: 'Due Date' }), width: 150 },
      { key: 'overdue', columnHeader: t('tasksTable.daysOverdue', { defaultValue: 'Days Overdue' }), width: 150 },
      { key: 'completedDate', columnHeader: t('tasksTable.completedAt', { defaultValue: 'Completed Date' }), width: 150 },
      { key: 'totalAllocation', columnHeader: t('tasksTable.totalAllocation', { defaultValue: 'Total Allocation' }), width: 150 },
      { key: 'overLoggedTime', columnHeader: t('tasksTable.overLoggedTime', { defaultValue: 'Over Logged Time' }), width: 150 },
    ],
    [t]
  );

  useEffect(() => {
    const getTasksByMemberId = async () => {
      setLoading(true);
      try {
        const res = await projectInsightsApiService.getMemberTasks({
          member_id: memberId,
          project_id: projectId,
          archived,
        });
        if (res.done) {
          setMemberTasks(res.body);
        }
      } catch (error) {
        console.error('Error fetching member tasks:', error);
      } finally {
        setLoading(false);
      }
    };

    getTasksByMemberId();
  }, [memberId, projectId, archived]);

  const renderColumnContent = (key: string, task: IInsightTasks) => {
    switch (key) {
      case 'name':
        return (
          <Tooltip title={decodeHtmlEntities(task.name)}>
            <Typography.Text>{decodeHtmlEntities(task.name)}</Typography.Text>
          </Tooltip>
        );
      case 'status':
        return (
          <Flex
            className={SOFT_COLOR_CLASS}
            gap={4}
            style={{
              width: 'fit-content',
              borderRadius: 6,
              paddingInline: 6,
              cursor: 'pointer',
              ...softColorVars(task.status_color),
            }}
          >
            <Typography.Text
              ellipsis={{ expanded: false }}
              style={{
                color: 'inherit',
                fontSize: 12,
              }}
            >
              {task.status}
            </Typography.Text>
          </Flex>
        );
      case 'dueDate':
        return task.end_date ? simpleDateFormat(task.end_date) : t('common.na', { defaultValue: 'N/A' });
      case 'overdue':
        return task.days_overdue ?? t('common.na', { defaultValue: 'N/A' });
      case 'completedDate':
        return task.completed_at ? simpleDateFormat(task.completed_at) : t('common.na', { defaultValue: 'N/A' });
      case 'totalAllocation':
        return task.total_minutes ?? t('common.na', { defaultValue: 'N/A' });
      case 'overLoggedTime':
        return task.overlogged_time ?? t('common.na', { defaultValue: 'N/A' });
      default:
        return null;
    }
  };

  return (
    <div
      className="min-h-0 max-w-full overflow-x-auto py-2 pl-12 pr-4"
      style={{ backgroundColor: 'var(--wl-column-bg)' }}
    >
      <table className="wl-plain-table w-full min-w-max">
        <thead>
          <tr>
            {columnsList.map(column => (
              <th
                key={column.key}
                style={{ width: column.width }}
              >
                {column.columnHeader}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {memberTasks.map(task => (
            <tr key={task.id}>
              {columnsList.map(column => (
                <td key={column.key} style={{ width: column.width }}>
                  {renderColumnContent(column.key, task)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default AssignedTasksListTable;
