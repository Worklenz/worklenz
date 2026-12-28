import { Popover, Table, Tag, Typography, theme } from '@/shared/antd-imports';
import type { TableColumnsType } from 'antd';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { formatHours } from '@/features/timesheets/format-hours';
import {
  availableByDay,
  groupByProject,
  type ReviewProject,
} from '@/features/timesheets/review-grid';
import type { IApprovalDetail, ITimesheetGridRow } from '@/types/timesheets/timesheets.types';

type Row =
  | { key: string; kind: 'group'; project: ReviewProject }
  | { key: string; kind: 'task'; task: ITimesheetGridRow }
  | { key: string; kind: 'empty' }
  | { key: string; kind: 'leave' }
  | { key: string; kind: 'available' }
  | { key: string; kind: 'total' };

const day = (date: string) => dayjs(`${date}T00:00:00`);
const dash = (seconds: number) => (seconds > 0 ? formatHours(seconds) : '–');

/** A read-only week by project, task and day, with the Leave, Available and Total rows. */
export const ReviewGrid = ({ week }: { week: IApprovalDetail }) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const available = availableByDay(week);
  const approvedLeave = new Map(week.leave.approved.map(item => [item.date, item.seconds]));
  const pendingLeave = new Map(week.leave.pending.map(item => [item.date, item.seconds]));

  const projects = groupByProject(week.grid);
  const rows: Row[] = [
    ...(projects.length === 0
      ? [{ key: 'empty', kind: 'empty' } as Row]
      : projects.flatMap((project): Row[] => [
          { key: `g-${project.projectId}`, kind: 'group', project },
          ...project.tasks.map((task): Row => ({ key: `t-${task.taskId}`, kind: 'task', task })),
        ])),
    { key: 'leave', kind: 'leave' },
    { key: 'available', kind: 'available' },
    { key: 'total', kind: 'total' },
  ];

  const allColumns = week.days.length + 2;
  const spanAll = (row: Row, isFirst: boolean) =>
    row.kind === 'group' || row.kind === 'empty' ? { colSpan: isFirst ? allColumns : 0 } : {};

  /** A cell with described entries opens them; any other is plain text. */
  const taskCell = (task: ITimesheetGridRow, date: string) => {
    const seconds = task.seconds[date] ?? 0;
    const logs = task.logs.filter(log => log.date === date);
    if (!logs.some(log => log.description)) return dash(seconds);
    const label = t('approvals.entries.label', {
      task: task.taskName,
      day: day(date).format('ddd D MMM'),
      hours: formatHours(seconds),
      defaultValue: '{{task}}, {{day}}: {{hours}} hrs, show entries',
    });
    return (
      <Popover
        trigger="click"
        title={task.taskName}
        content={
          <ul style={{ margin: 0, paddingInlineStart: 16, maxWidth: 280 }}>
            {logs.map(log => (
              <li key={log.id}>
                {log.start.slice(11, 16)}–{log.end.slice(11, 16)} · {formatHours(log.seconds)}
                {log.description && <div>{log.description}</div>}
              </li>
            ))}
          </ul>
        }
      >
        <button
          type="button"
          aria-label={label}
          className="cursor-pointer border-0 bg-transparent p-0 underline decoration-dotted"
          style={{ color: token.colorText }}
        >
          {formatHours(seconds)}
        </button>
      </Popover>
    );
  };

  const columns: TableColumnsType<Row> = [
    {
      key: 'task',
      title: t('grid.columns.task', { defaultValue: 'Task' }),
      fixed: 'left',
      width: 200,
      onCell: row => spanAll(row, true),
      render: (_, row) => {
        switch (row.kind) {
          case 'group':
            return (
              <Typography.Text strong>
                {row.project.projectName}
                {week.showTeamLabel && row.project.teamName && (
                  <Typography.Text type="secondary"> · {row.project.teamName}</Typography.Text>
                )}
              </Typography.Text>
            );
          case 'task':
            return row.task.taskName;
          case 'empty':
            return (
              <Typography.Text type="secondary">
                {t('approvals.noTime', { defaultValue: 'No time logged.' })}
              </Typography.Text>
            );
          case 'leave':
            return t('grid.leave', { defaultValue: 'Leave' });
          case 'available':
            return t('approvals.available', { defaultValue: 'Available' });
          case 'total':
            return (
              <Typography.Text strong>
                {t('grid.total', { defaultValue: 'Total (incl. leave)' })}
              </Typography.Text>
            );
        }
      },
    },
    ...week.days.map((item): TableColumnsType<Row>[number] => ({
      key: item.date,
      align: 'center',
      width: 80,
      onCell: row => spanAll(row, false),
      title: (
        <div style={{ color: item.isWorkingDay ? undefined : token.colorTextTertiary }}>
          <div>{day(item.date).format('ddd D')}</div>
          {item.isHoliday && item.holidayName && (
            <div style={{ fontSize: token.fontSizeSM, fontWeight: 400 }}>{item.holidayName}</div>
          )}
        </div>
      ),
      render: (_, row) => {
        switch (row.kind) {
          case 'task':
            return taskCell(row.task, item.date);
          case 'leave': {
            const approved = approvedLeave.get(item.date) ?? 0;
            const pending = pendingLeave.get(item.date) ?? 0;
            if (approved === 0 && pending === 0) return '–';
            return (
              <div>
                {approved > 0 && <div>{formatHours(approved)}</div>}
                {pending > 0 && (
                  <div>
                    {formatHours(pending)}{' '}
                    <Tag style={{ marginInlineEnd: 0 }}>
                      {t('grid.pending', { defaultValue: 'pending' })}
                    </Tag>
                  </div>
                )}
              </div>
            );
          }
          case 'available':
            return dash(available[item.date] ?? 0);
          case 'total':
            return dash(item.loggedSeconds + item.leaveSeconds);
          default:
            return null;
        }
      },
    })),
    {
      key: 'rowTotal',
      title: t('grid.columns.total', { defaultValue: 'Total' }),
      align: 'center',
      width: 80,
      onCell: row => spanAll(row, false),
      render: (_, row) => {
        switch (row.kind) {
          case 'task':
            return <strong>{formatHours(row.task.totalSeconds)}</strong>;
          case 'leave':
            return <strong>{formatHours(week.leaveSeconds)}</strong>;
          case 'available':
            return <strong>{formatHours(Math.max(0, week.availableSeconds))}</strong>;
          case 'total':
            return <strong>{formatHours(week.reportedSeconds)}</strong>;
          default:
            return null;
        }
      },
    },
  ];

  return (
    <Table<Row>
      size="small"
      bordered
      pagination={false}
      rowKey="key"
      columns={columns}
      dataSource={rows}
      scroll={{ x: 'max-content' }}
      aria-label={t('approvals.gridLabel', { defaultValue: 'Week by task and day' })}
    />
  );
};
