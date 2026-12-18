// Pure helpers behind the Roadmap task list's Assignee / Start date / Duration columns.
// They read the same GanttTask fields the timeline bars use, so the cells and the bars
// cannot disagree.
import type { GanttTask } from '../../types/gantt-types';
import { toIntlLocale } from '../../utils/intl-locale';

export const EMPTY_CELL = '–';
export const MAX_VISIBLE_ASSIGNEES = 3;

const toValidDate = (value: Date | string | null | undefined): Date | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const dayNumber = (date: Date): number =>
  Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);

/** The date shown in the Start column: the start date, or the only date a milestone has. */
export const getDisplayDate = (task: Pick<GanttTask, 'start_date' | 'end_date'>): Date | null =>
  toValidDate(task.start_date) ?? toValidDate(task.end_date);

/** "6 Jan 2026" in the user's locale, or "–" when the task has no date at all. */
export const formatStartDate = (
  task: Pick<GanttTask, 'start_date' | 'end_date'>,
  locale?: string
): string => {
  const date = getDisplayDate(task);
  if (!date) return EMPTY_CELL;
  return new Intl.DateTimeFormat(toIntlLocale(locale), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
};

/**
 * Calendar days from start to end, inclusive ("5d"; same day is "1d"). A milestone — a task
 * with only one of its two dates — is "0d"; a task with neither date is "–".
 */
export const formatDuration = (task: Pick<GanttTask, 'start_date' | 'end_date'>): string => {
  const start = toValidDate(task.start_date);
  const end = toValidDate(task.end_date);
  if (!start && !end) return EMPTY_CELL;
  if (!start || !end) return '0d';
  const days = dayNumber(end) - dayNumber(start) + 1;
  return `${Math.max(days, 1)}d`;
};

export interface AssigneeView {
  key: string;
  name: string;
  avatarUrl?: string;
  color?: string;
}

export const getAssignees = (task: Pick<GanttTask, 'assignees'>): AssigneeView[] =>
  (task.assignees ?? []).map((a, index) => ({
    key: a.team_member_id || a.id || `assignee-${index}`,
    name: a.name || a.assignee_name || '',
    avatarUrl: a.avatar_url || undefined,
    color: a.color_code,
  }));
