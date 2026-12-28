import { useMemo, useRef, useState } from 'react';
import { Alert, Button, CloseOutlined, PlusOutlined, Table, Tag, Typography, theme } from '@/shared/antd-imports';
import type { TableColumnsType } from 'antd';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { useAuthService } from '@/hooks/useAuth';
import { formatHours } from '@/features/timesheets/format-hours';
import { cellKey, useCellSaver } from '@/features/timesheets/useCellSaver';
import { useGridRows, type GridProjectGroup, type GridTaskRow } from '@/features/timesheets/useGridRows';
import type { IMyTimesheetWeek } from '@/types/timesheets/timesheets.types';
import { AddTaskRowModal } from './AddTaskRowModal';
import { CopyLastWeekButton } from './CopyLastWeekButton';
import { EntriesDrawer } from './EntriesDrawer';
import { GridCell } from './GridCell';

type Row =
  | { key: string; kind: 'group'; group: GridProjectGroup }
  | { key: string; kind: 'task'; task: GridTaskRow }
  | { key: string; kind: 'empty' }
  | { key: string; kind: 'leave' }
  | { key: string; kind: 'total' };

interface WeekGridProps {
  week: IMyTimesheetWeek;
  /** A refetch is under way. The grid keeps showing the last data. */
  busy?: boolean;
  /** Say why the grid is read-only. Off where the week status banners already do. */
  showReadOnlyNotice?: boolean;
}

/** The task and day whose entries are open in the drawer. */
interface DrawerTarget {
  taskId: string;
  taskName: string;
  date: string;
}

const dayLabel = (date: string) => dayjs(`${date}T00:00:00`).format('ddd D MMM');

export const WeekGrid = ({ week, busy = false, showReadOnlyNotice = false }: WeekGridProps) => {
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

  const taskCount = groups.reduce((count, group) => count + group.rows.length, 0);
  const rows: Row[] = [
    ...(taskCount === 0
      ? [{ key: 'empty', kind: 'empty' } as Row]
      : groups.flatMap((group): Row[] => [
          { key: `g-${group.projectId}`, kind: 'group', group },
          ...group.rows.map((task): Row => ({ key: `t-${task.taskId}`, kind: 'task', task })),
        ])),
    { key: 'leave', kind: 'leave' },
    { key: 'total', kind: 'total' },
  ];

  const moveDown = (column: number, fromRow: number) => {
    const inputs = containerRef.current?.querySelectorAll<HTMLInputElement>(`[data-cell-col="${column}"] input`);
    inputs?.[fromRow + 1]?.focus();
  };

  const allColumns = days.length + 2;
  const spanAll = (row: Row, isFirst: boolean) =>
    row.kind === 'group' || row.kind === 'empty' ? { colSpan: isFirst ? allColumns : 0 } : {};

  const taskRowIndex = (taskId: string) => groups.flatMap(group => group.rows).findIndex(row => row.taskId === taskId);

  const columns: TableColumnsType<Row> = [
    {
      key: 'task',
      title: t('grid.columns.task', { defaultValue: 'Task' }),
      fixed: 'left',
      width: 240,
      onCell: row => spanAll(row, true),
      render: (_, row) => {
        switch (row.kind) {
          case 'group':
            return (
              <Typography.Text strong>
                <span
                  aria-hidden="true"
                  style={{
                    display: 'inline-block',
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    marginInlineEnd: 8,
                    background: row.group.projectColor ?? token.colorTextQuaternary,
                  }}
                />
                {row.group.projectName}
                {week.showTeamLabel && row.group.teamName && (
                  <Typography.Text type="secondary"> · {row.group.teamName}</Typography.Text>
                )}
              </Typography.Text>
            );
          case 'task':
            return (
              <div className="flex items-center gap-2">
                <span>{row.task.taskName}</span>
                {row.task.billable === true && (
                  <Tag color="success" style={{ marginInlineEnd: 0 }}>
                    {t('grid.billable', { defaultValue: 'Billable' })}
                  </Tag>
                )}
                {row.task.isLocal && !readOnly && (
                  <Button
                    type="text"
                    size="small"
                    icon={<CloseOutlined aria-hidden />}
                    aria-label={t('grid.removeRow', { task: row.task.taskName, defaultValue: 'Remove row {{task}}' })}
                    onClick={() => removeRow(row.task.taskId)}
                  />
                )}
              </div>
            );
          case 'empty':
            return (
              <Typography.Text type="secondary">
                {t('myWeek.empty', { defaultValue: 'No time logged for this week yet.' })}
              </Typography.Text>
            );
          case 'leave':
            return (
              <span>
                {t('grid.leave', { defaultValue: 'Leave' })}{' '}
                <Typography.Text type="secondary" style={{ fontWeight: 400 }}>
                  {t('grid.leaveHint', { defaultValue: '· from the time-off calendar' })}
                </Typography.Text>
              </span>
            );
          case 'total':
            return <Typography.Text strong>{t('grid.total', { defaultValue: 'Total (incl. leave)' })}</Typography.Text>;
        }
      },
    },
    ...days.map((day, column): TableColumnsType<Row>[number] => ({
      key: day.date,
      align: 'center',
      width: 96,
      onCell: row => spanAll(row, false),
      title: (
        <div style={{ color: day.isWorkingDay ? undefined : token.colorTextTertiary }}>
          <div aria-label={dayLabel(day.date)}>{dayjs(`${day.date}T00:00:00`).format('ddd D')}</div>
          {day.isHoliday && day.holidayName && (
            <div style={{ fontSize: token.fontSizeSM, fontWeight: 400, color: token.colorWarning }}>{day.holidayName}</div>
          )}
        </div>
      ),
      render: (_, row) => {
        switch (row.kind) {
          case 'task': {
            const key = cellKey(row.task.taskId, day.date);
            const state = cells[key];
            const apiSeconds = row.task.seconds[day.date] ?? 0;
            const seconds = state && state.status !== 'error' ? state.seconds : apiSeconds;
            return (
              <GridCell
                ariaLabel={`${row.task.taskName}, ${dayLabel(day.date)}`}
                seconds={seconds}
                entries={row.task.entries[day.date] ?? 0}
                readOnly={readOnly}
                column={column}
                state={state}
                onEdit={() => clearError(row.task.taskId, day.date)}
                onCommit={value => save(row.task.taskId, day.date, value)}
                onEnter={() => moveDown(column, taskRowIndex(row.task.taskId))}
                onOpenEntries={() => setDrawer({ taskId: row.task.taskId, taskName: row.task.taskName, date: day.date })}
              />
            );
          }
          case 'leave': {
            const approved = approvedLeave.get(day.date) ?? 0;
            const pending = pendingLeave.get(day.date) ?? 0;
            if (approved === 0 && pending === 0) return '–';
            return (
              <div>
                {approved > 0 && <div>{formatHours(approved)}</div>}
                {pending > 0 && (
                  <div style={{ color: token.colorTextDisabled }}>
                    {formatHours(pending)}{' '}
                    <Tag style={{ marginInlineEnd: 0 }}>{t('grid.pending', { defaultValue: 'pending' })}</Tag>
                  </div>
                )}
              </div>
            );
          }
          case 'total': {
            const total = day.loggedSeconds + day.leaveSeconds;
            return total > 0 ? formatHours(total) : '–';
          }
          default:
            return null;
        }
      },
    })),
    {
      key: 'rowTotal',
      title: t('grid.columns.total', { defaultValue: 'Total' }),
      align: 'center',
      width: 88,
      onCell: row => spanAll(row, false),
      render: (_, row) => {
        switch (row.kind) {
          case 'task':
            return <strong>{formatHours(row.task.totalSeconds)}</strong>;
          case 'leave':
            return <strong>{formatHours(week.leaveSeconds)}</strong>;
          case 'total':
            return <strong>{formatHours(week.reportedSeconds)}</strong>;
          default:
            return null;
        }
      },
    },
  ];

  return (
    <div className="flex flex-col gap-3" ref={containerRef} aria-busy={busy}>
      {readOnly && showReadOnlyNotice && <Alert type="info" showIcon message={readOnlyReason} />}
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <Button icon={<PlusOutlined aria-hidden />} onClick={() => setAddOpen(true)}>
            {t('grid.addRow.button', { defaultValue: 'Add task row' })}
          </Button>
          <CopyLastWeekButton previousWeek={week.window.previous} onCopy={addRows} />
        </div>
      )}
      <Table<Row>
        size="small"
        bordered
        pagination={false}
        rowKey="key"
        columns={columns}
        dataSource={rows}
        scroll={{ x: 'max-content' }}
        aria-label={t('grid.ariaLabel', { defaultValue: 'Weekly timesheet' })}
      />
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
