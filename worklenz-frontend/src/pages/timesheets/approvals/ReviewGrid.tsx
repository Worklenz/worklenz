import { Popover, Typography, theme } from '@/shared/antd-imports';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { WeekGridCard, WeekGridTable } from '@/components/shared/week-grid/WeekGridTable';
import {
  hoursLabel,
  WeekGridDayTotal,
  WeekGridGroupRow,
  WeekGridLeaveCell,
  WeekGridWeekTotal,
} from '@/components/shared/week-grid/WeekGridCells';
import { formatHours } from '@/features/timesheets/format-hours';
import {
  approvedLeaveTotal,
  availableByDay,
  dayHours,
  dayReported,
  groupByProject,
  isFullLeaveDay,
} from '@/features/timesheets/review-grid';
import type { IApprovalDetail, ITimesheetGridRow } from '@/types/timesheets/timesheets.types';

const day = (date: string) => dayjs(`${date}T00:00:00`);
const dash = (seconds: number) => (seconds > 0 ? hoursLabel(seconds) : '–');

/** A read-only week by project, task and day, with the Leave and Available rows and the totals. */
export const ReviewGrid = ({ week }: { week: IApprovalDetail }) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const available = availableByDay(week);
  const required = dayHours(week);
  const approvedLeave = new Map(week.leave.approved.map(item => [item.date, item.seconds]));
  const pendingLeave = new Map(week.leave.pending.map(item => [item.date, item.seconds]));
  const projects = groupByProject(week.grid);
  const allColumns = week.days.length + 2;
  // The reviewer reads the member's week, so the note does not say "you".
  const leaveNote = t('approvals.onLeave', { defaultValue: 'On approved leave this day' });
  const fullLeaveDays = new Set(week.days.filter(item => isFullLeaveDay(item, week.dailySeconds)).map(item => item.date));
  const headerDays = week.days.map(item => (fullLeaveDays.has(item.date) ? { ...item, note: leaveNote } : item));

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
          {hoursLabel(seconds)}
        </button>
      </Popover>
    );
  };

  const totalCell = (seconds: number) => (
    <td className="week-grid-total">
      <span className="week-grid-figure">{hoursLabel(seconds)}</span>
    </td>
  );

  return (
    <WeekGridCard>
      <WeekGridTable
        label={t('approvals.gridLabel', { defaultValue: 'Week by task and day' })}
        taskTitle={t('grid.columns.task', { defaultValue: 'Task' })}
        totalTitle={t('grid.columns.total', { defaultValue: 'Total' })}
        days={headerDays}
        footer={
          <tr>
            <th scope="row">
              {week.countTimeOff
                ? t('grid.total', { defaultValue: 'Total (incl. leave)' })
                : t('grid.totalLogged', { defaultValue: 'Total logged' })}
            </th>
            {week.days.map(item => (
              <WeekGridDayTotal key={item.date} seconds={dayReported(item, week.countTimeOff)} required={required[item.date]} />
            ))}
            <WeekGridWeekTotal seconds={week.reportedSeconds} required={week.requiredSeconds} />
          </tr>
        }
      >
        {projects.length === 0 ? (
          <tr>
            <td colSpan={allColumns}>
              <span className="week-grid-span-label">
                <Typography.Text type="secondary">
                  {t('approvals.noTime', { defaultValue: 'No time logged.' })}
                </Typography.Text>
              </span>
            </td>
          </tr>
        ) : (
          projects.flatMap(project => [
            <WeekGridGroupRow
              key={`g-${project.projectId}`}
              columns={allColumns}
              color={project.projectColor ?? token.colorTextQuaternary}
            >
              {project.projectName}
              {week.showTeamLabel && project.teamName && (
                <Typography.Text type="secondary"> · {project.teamName}</Typography.Text>
              )}
            </WeekGridGroupRow>,
            ...project.tasks.map(task => (
              <tr key={task.taskId}>
                <th scope="row">
                  <span className="week-grid-task-name" title={task.taskName}>{task.taskName}</span>
                </th>
                {week.days.map(item => (
                  <td key={item.date} title={fullLeaveDays.has(item.date) ? leaveNote : undefined}>
                    {taskCell(task, item.date)}
                  </td>
                ))}
                {totalCell(task.totalSeconds)}
              </tr>
            )),
          ])
        )}
        <tr>
          <th scope="row">{t('grid.leave', { defaultValue: 'Leave' })}</th>
          {week.days.map(item => (
            <WeekGridLeaveCell
              key={item.date}
              approved={approvedLeave.get(item.date) ?? 0}
              pending={pendingLeave.get(item.date) ?? 0}
              pendingLabel={t('grid.pending', { defaultValue: 'pending' })}
            />
          ))}
          {totalCell(approvedLeaveTotal(week.leave))}
        </tr>
        <tr>
          <th scope="row">{t('approvals.available', { defaultValue: 'Available' })}</th>
          {week.days.map(item => (
            <td key={item.date}>{dash(available[item.date] ?? 0)}</td>
          ))}
          {totalCell(Math.max(0, week.availableSeconds))}
        </tr>
      </WeekGridTable>
    </WeekGridCard>
  );
};
