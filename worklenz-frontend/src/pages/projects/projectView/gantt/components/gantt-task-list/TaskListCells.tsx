import React, { memo, useCallback } from 'react';
import { SettingOutlined } from '@/shared/icons';
import { Checkbox, Dropdown } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import Avatar from '@/components/Avatar';
import Tooltip from '@/components/Tooltip';
import { useAppSelector } from '@/hooks/useAppSelector';
import type { GanttTask } from '../../types/gantt-types';
import {
  EMPTY_CELL,
  MAX_VISIBLE_ASSIGNEES,
  formatDuration,
  formatStartDate,
  getAssignees,
} from './task-list-cells';
import {
  COLUMN_MIN_WIDTH,
  OPTIONAL_COLUMNS,
  type OptionalColumnKey,
  type TaskListColumnPrefs,
} from './task-list-columns';

const CELL_CLASS =
  'min-w-0 px-2 flex items-center text-xs text-gray-600 dark:text-gray-300 whitespace-nowrap overflow-hidden';

export const COLUMN_LABEL_KEY: Record<OptionalColumnKey, string> = {
  assignee: 'list.assigneeColumn',
  startDate: 'list.startDateColumn',
  duration: 'list.durationColumn',
};
export const COLUMN_LABEL_DEFAULT: Record<OptionalColumnKey, string> = {
  assignee: 'Assignee',
  startDate: 'Start date',
  duration: 'Duration',
};

/** Up to 3 overlapping avatars, then "+N"; the tooltip lists every name. */
export const AssigneeCell: React.FC<{ task: GanttTask }> = memo(({ task }) => {
  const isDarkMode = useAppSelector(state => state.themeReducer?.mode === 'dark');
  const assignees = getAssignees(task);
  if (assignees.length === 0) return null;

  const visible = assignees.slice(0, MAX_VISIBLE_ASSIGNEES);
  const extra = assignees.length - visible.length;
  const allNames = assignees.map(a => a.name).filter(Boolean).join(', ');

  return (
    <Tooltip title={allNames} isDarkMode={isDarkMode}>
      <div className="flex items-center -space-x-1.5" data-testid="assignee-avatars">
        {visible.map(a => (
          <Avatar
            key={a.key}
            name={a.name}
            src={a.avatarUrl}
            size={22}
            isDarkMode={isDarkMode}
            backgroundColor={a.color}
            className="border-2 border-white dark:border-gray-800"
          />
        ))}
        {extra > 0 && (
          <span
            data-testid="assignee-overflow"
            className="ml-1 pl-1.5 text-[11px] font-medium text-gray-500 dark:text-gray-400"
          >
            +{extra}
          </span>
        )}
      </div>
    </Tooltip>
  );
});
AssigneeCell.displayName = 'AssigneeCell';

interface TaskDataCellsProps {
  task: GanttTask;
  isPhase: boolean;
  shownColumns: OptionalColumnKey[];
  onCellClick?: (e: React.MouseEvent) => void;
}

export const TaskDataCells: React.FC<TaskDataCellsProps> = memo(
  ({ task, isPhase, shownColumns, onCellClick }) => {
    const { i18n } = useTranslation('gantt');
    return (
      <>
        {shownColumns.map(key => {
          let content: React.ReactNode = null;
          if (key === 'assignee') {
            content = isPhase ? null : <AssigneeCell task={task} />;
          } else if (isPhase) {
            // Group headers (phase / status / priority) keep their date-range pill in the
            // name cell, so Start and Duration stay empty here.
            content = null;
          } else if (key === 'startDate') {
            content = <span data-testid="start-cell">{formatStartDate(task, i18n?.language)}</span>;
          } else {
            content = <span data-testid="duration-cell">{formatDuration(task)}</span>;
          }
          return (
            <div key={key} className={CELL_CLASS} data-column={key} onClick={onCellClick}>
              {content ?? <span aria-hidden className="sr-only">{EMPTY_CELL}</span>}
            </div>
          );
        })}
      </>
    );
  }
);
TaskDataCells.displayName = 'TaskDataCells';

interface HeaderProps {
  prefs: TaskListColumnPrefs;
  shownColumns: OptionalColumnKey[];
  gridTemplate: string;
  height: number;
  onToggle: (key: OptionalColumnKey, visible: boolean) => void;
  onResizeStart: (key: OptionalColumnKey, e: React.PointerEvent) => void;
}

export const TaskListHeader: React.FC<HeaderProps> = ({
  prefs,
  shownColumns,
  gridTemplate,
  height,
  onToggle,
  onResizeStart,
}) => {
  const { t } = useTranslation('gantt');
  const label = useCallback(
    (key: OptionalColumnKey) => t(COLUMN_LABEL_KEY[key], { defaultValue: COLUMN_LABEL_DEFAULT[key] }),
    [t]
  );

  const menu = (
    <div
      className="rounded-md [box-shadow:var(--wl-shadow-lg)] border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 py-1 min-w-[160px]"
      role="menu"
    >
      <div className="px-3 py-1 text-xs text-gray-400">{t('list.columns', { defaultValue: 'Columns' })}</div>
      <div className="px-3 py-1">
        <Checkbox checked disabled>
          {t('list.taskNameColumn', { defaultValue: 'Task Name' })}
        </Checkbox>
      </div>
      {OPTIONAL_COLUMNS.map(key => (
        <div key={key} className="px-3 py-1">
          <Checkbox checked={prefs.visible[key]} onChange={e => onToggle(key, e.target.checked)}>
            {label(key)}
          </Checkbox>
        </div>
      ))}
    </div>
  );

  return (
    <div
      className="grid items-center w-full text-gray-700 dark:text-gray-300"
      style={{ gridTemplateColumns: gridTemplate, height }}
      data-testid="gantt-task-list-header"
    >
      <div className="px-4 flex items-center justify-between min-w-0">
        <span className="truncate">{t('list.taskNameColumn', { defaultValue: 'Task Name' })}</span>
        <Dropdown popupRender={() => menu} trigger={['click']} placement="bottomRight">
          <button
            type="button"
            aria-label={t('list.columns', { defaultValue: 'Columns' })}
            className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 text-gray-500 dark:text-gray-400"
          >
            <SettingOutlined className="text-xs" />
          </button>
        </Dropdown>
      </div>
      {shownColumns.map(key => (
        <div
          key={key}
          className="relative px-2 h-full flex items-center truncate border-l border-gray-100 dark:border-gray-700"
          data-column={key}
        >
          <span className="truncate">{label(key)}</span>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={`Resize ${label(key)}`}
            data-testid={`resize-${key}`}
            title={`min ${COLUMN_MIN_WIDTH[key]}px`}
            onPointerDown={e => onResizeStart(key, e)}
            className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-blue-400/40"
          />
        </div>
      ))}
    </div>
  );
};
