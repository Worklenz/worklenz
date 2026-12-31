import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, CloseOutlined, PlusOutlined, Tag, Typography, theme } from '@/shared/antd-imports';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { useAuthService } from '@/hooks/useAuth';
import { WeekGridCard, WeekGridTable } from '@/components/shared/week-grid/WeekGridTable';
import {
  hoursLabel,
  WeekGridDayTotal,
  WeekGridGroupRow,
  WeekGridLeaveCell,
  WeekGridLegend,
  WeekGridWeekTotal,
} from '@/components/shared/week-grid/WeekGridCells';
import { approvedLeaveTotal, dayHours, dayReported, isFullLeaveDay } from '@/features/timesheets/review-grid';
import { cellKey, useCellSaver } from '@/features/timesheets/useCellSaver';
import { useGridRows, type GridTaskRow } from '@/features/timesheets/useGridRows';
import type { IMyTimesheetWeek } from '@/types/timesheets/timesheets.types';
import { AddTaskRowModal } from './AddTaskRowModal';
import { CopyLastWeekButton } from './CopyLastWeekButton';
import { EntriesDrawer } from './EntriesDrawer';
import { GridCell } from './GridCell';

interface WeekGridProps {
  week: IMyTimesheetWeek;
  /** A refetch is under way. The grid keeps showing the last data. */
  busy?: boolean;
  /** Say why the grid is read-only. Off where the week status banners already do. */
  showReadOnlyNotice?: boolean;
  /** The week navigator, shown at the start of the grid's top bar. */
  navigation?: ReactNode;
}

/** The task and day whose entries are open in the drawer. */
interface DrawerTarget {
  taskId: string;
  taskName: string;
  date: string;
}

const dayLabel = (date: string) => dayjs(`${date}T00:00:00`).format('ddd D MMM');

export const WeekGrid = ({ week, busy = false, showReadOnlyNotice = false, navigation }: WeekGridProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const userId = useAuthService().getCurrentSession()?.id;
  const containerRef = useRef<HTMLDivElement>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [drawer, setDrawer] = useState<DrawerTarget | null>(null);

  const { groups, addRows, removeRow } = useGridRows(userId, week.weekStart, week.grid);
  const { cells, save, clearError, scheduleRefetch } = useCellSaver(week.weekStart, week);

  const isFuture = week.canSubmit.code === 'FUTURE_WEEK';
  const readOnly = !week.editable || isFuture;
  const readOnlyReason = isFuture
    ? t('grid.readOnly.future', { defaultValue: 'This week has not started yet, so it cannot be edited.' })
    : week.status === 'submitted'
      ? t('grid.readOnly.submitted', { defaultValue: 'This week is submitted. Recall it to make changes.' })
      : t('grid.readOnly.approved', { defaultValue: 'This week is approved and locked.' });

  const days = week.days;
  const leaveBy = (list: { date: string; seconds: number }[]) => new Map(list.map(item => [item.date, item.seconds]));
  const approvedLeave = useMemo(() => leaveBy(week.leave.approved), [week.leave.approved]);
  const pendingLeave = useMemo(() => leaveBy(week.leave.pending), [week.leave.pending]);

  const tasks = groups.flatMap(group => group.rows);
  const required = dayHours(week);
  const leaveNote = t('grid.onLeave', { defaultValue: "You're on approved leave this day" });
  const fullLeaveDays = new Set(days.filter(day => isFullLeaveDay(day, week.dailySeconds)).map(day => day.date));
  const headerDays = days.map(day => (fullLeaveDays.has(day.date) ? { ...day, note: leaveNote } : day));

  const moveDown = (column: number, fromRow: number) => {
    const inputs = containerRef.current?.querySelectorAll<HTMLInputElement>(`[data-cell-col="${column}"] input`);
    inputs?.[fromRow + 1]?.focus();
  };

  const allColumns = days.length + 2;

  const taskRow = (task: GridTaskRow) => (
    <tr key={task.taskId}>
      <th scope="row">
        <div className="flex flex-wrap items-center gap-2">
          <span className="week-grid-task-name" title={task.taskName}>{task.taskName}</span>
          {task.billable === true && (
            <Tag color="success" style={{ marginInlineEnd: 0 }}>
              {t('grid.billable', { defaultValue: 'Billable' })}
            </Tag>
          )}
          {task.isLocal && !readOnly && (
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined aria-hidden />}
              aria-label={t('grid.removeRow', { task: task.taskName, defaultValue: 'Remove row {{task}}' })}
              onClick={() => removeRow(task.taskId)}
            />
          )}
        </div>
      </th>
      {days.map((day, column) => {
        const state = cells[cellKey(task.taskId, day.date)];
        const apiSeconds = task.seconds[day.date] ?? 0;
        const seconds = state && state.status !== 'error' ? state.seconds : apiSeconds;
        return (
          <td key={day.date}>
            <GridCell
              ariaLabel={`${task.taskName}, ${dayLabel(day.date)}`}
              seconds={seconds}
              entries={task.entries[day.date] ?? 0}
              readOnly={readOnly}
              column={column}
              state={state}
              leaveHint={fullLeaveDays.has(day.date) ? leaveNote : undefined}
              onEdit={() => clearError(task.taskId, day.date)}
              onCommit={value => save(task.taskId, day.date, value)}
              onEnter={() => moveDown(column, tasks.findIndex(item => item.taskId === task.taskId))}
              onOpenEntries={() => setDrawer({ taskId: task.taskId, taskName: task.taskName, date: day.date })}
            />
          </td>
        );
      })}
      <td className="week-grid-total">
        <span className="week-grid-figure">{hoursLabel(task.totalSeconds)}</span>
      </td>
    </tr>
  );

  const toolbar = (
    <>
      {navigation}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <Button size="small" icon={<PlusOutlined aria-hidden />} onClick={() => setAddOpen(true)}>
            {t('grid.addRow.button', { defaultValue: 'Add task row' })}
          </Button>
          <CopyLastWeekButton previousWeek={week.window.previous} onCopy={addRows} />
        </div>
      )}
      <WeekGridLegend
        label={t('grid.legend.label', { defaultValue: 'Legend' })}
        items={[
          { swatch: 'billable', text: t('grid.billable', { defaultValue: 'Billable' }) },
          { swatch: 'time-off', text: t('grid.leave', { defaultValue: 'Leave' }) },
          { swatch: 'time-off', text: t('grid.legend.holiday', { defaultValue: 'Holiday' }) },
          { swatch: 'pending', text: t('grid.legend.pendingLeave', { defaultValue: 'Pending leave' }) },
        ]}
      />
    </>
  );

  return (
    <div className="flex flex-col gap-3" ref={containerRef}>
      {readOnly && showReadOnlyNotice && <Alert type="info" showIcon message={readOnlyReason} />}
      <WeekGridCard toolbar={toolbar} busy={busy}>
        <WeekGridTable
          label={t('grid.ariaLabel', { defaultValue: 'Weekly timesheet' })}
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
              {days.map(day => (
                <WeekGridDayTotal key={day.date} seconds={dayReported(day, week.countTimeOff)} required={required[day.date]} />
              ))}
              <WeekGridWeekTotal seconds={week.reportedSeconds} required={week.requiredSeconds} />
            </tr>
          }
        >
          {tasks.length === 0 ? (
            <tr>
              <td colSpan={allColumns}>
                <span className="week-grid-span-label">
                  <Typography.Text type="secondary">
                    {t('myWeek.empty', { defaultValue: 'No time logged for this week yet.' })}
                  </Typography.Text>
                </span>
              </td>
            </tr>
          ) : (
            groups.flatMap(group => [
              <WeekGridGroupRow
                key={`g-${group.projectId}`}
                columns={allColumns}
                color={group.projectColor ?? token.colorTextQuaternary}
              >
                {group.projectName}
                {week.showTeamLabel && group.teamName && (
                  <Typography.Text type="secondary"> · {group.teamName}</Typography.Text>
                )}
              </WeekGridGroupRow>,
              ...group.rows.map(taskRow),
            ])
          )}
          <tr>
            <th scope="row">
              {t('grid.leave', { defaultValue: 'Leave' })}{' '}
              <Typography.Text type="secondary">
                {t('grid.leaveHint', { defaultValue: '· from the time-off calendar' })}
              </Typography.Text>
            </th>
            {days.map(day => (
              <WeekGridLeaveCell
                key={day.date}
                approved={approvedLeave.get(day.date) ?? 0}
                pending={pendingLeave.get(day.date) ?? 0}
                pendingLabel={t('grid.pending', { defaultValue: 'pending' })}
              />
            ))}
            <td className="week-grid-total">
              <span className="week-grid-figure">{hoursLabel(approvedLeaveTotal(week.leave))}</span>
            </td>
          </tr>
        </WeekGridTable>
      </WeekGridCard>
      <AddTaskRowModal
        open={addOpen}
        onCancel={() => setAddOpen(false)}
        onAdd={row => {
          addRows([row]);
          setAddOpen(false);
        }}
      />
      {drawer && (
        <EntriesDrawer
          taskId={drawer.taskId}
          taskName={drawer.taskName}
          date={drawer.date}
          // From the week, not the row state, so the list follows every refetch.
          entries={week.grid.find(row => row.taskId === drawer.taskId)?.logs.filter(log => log.date === drawer.date) ?? []}
          readOnlyReason={
            readOnly
              ? week.editable
                ? readOnlyReason
                : t('grid.errors.locked', { defaultValue: 'This week is locked. Refresh to see its status.' })
              : undefined
          }
          onClose={() => setDrawer(null)}
          onChanged={() => {
            clearError(drawer.taskId, drawer.date);
            scheduleRefetch();
          }}
        />
      )}
    </div>
  );
};
