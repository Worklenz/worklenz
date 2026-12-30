import { useMemo } from 'react';
import { useFetchWorkingCalendarQuery } from '@/api/schedule/scheduleApi';
import {
  TaskHoursInput,
  WorkingCalendar,
  createWorkingCalendar,
  roundHours,
  taskHoursByDay,
  taskWorkingDays,
} from '@/utils/task-hours';

/**
 * Glue between the Planner views and the shared per-day hours util (`@/utils/task-hours`),
 * so Schedule and Workload derive a task's hours from the same rules.
 */

/** A task row from `/schedule-gannt-v2/tasks`. */
export interface TimelineTask {
  id: string;
  start_date?: string | null;
  end_date?: string | null;
  total_minutes?: number | string | null;
  assignees?: Array<{ id: string }>;
  unlisted_assignee_ids?: string[];
  leave_day_only_assignee_ids?: string[];
  time_off_adjustments?: TaskHoursInput['adjustments'];
}

const day = (value?: string | null) => (value ? String(value).slice(0, 10) : null);

/**
 * Maps a timeline task onto the util's input. `range` and `totalMinutes` are passed in so a
 * live drag or a pending estimate edit is reflected before it is saved.
 */
export function toTaskHoursInput(
  task: TimelineTask,
  range: { start: string | null; end: string | null },
  totalMinutes: number
): TaskHoursInput {
  return {
    taskId: task.id,
    startDate: day(range.start),
    endDate: day(range.end),
    totalMinutes: Number(totalMinutes) || 0,
    assigneeIds: [...(task.assignees ?? []).map(assignee => assignee.id), ...(task.unlisted_assignee_ids ?? [])],
    // Sent by the backend when approved time off changed the task.
    leaveDayOnlyAssigneeIds: task.leave_day_only_assignee_ids,
    adjustments: task.time_off_adjustments,
  };
}

const MAX_CALENDAR_YEARS = 10;

/**
 * The holiday lookup range for a set of tasks: whole years, from the earliest to the latest
 * date. Whole years keep the request (and its cache entry) stable while tasks are dragged
 * around, and a holiday far outside the visible days still counts toward a task's split.
 */
export function calendarRangeFor(tasks: TimelineTask[]): { startDate: string; endDate: string } | null {
  let minYear = Infinity;
  let maxYear = -Infinity;
  for (const task of tasks) {
    for (const value of [task.start_date, task.end_date]) {
      const year = Number(String(value ?? '').slice(0, 4));
      if (!Number.isInteger(year) || year < 1970 || year > 2200) continue;
      minYear = Math.min(minYear, year);
      maxYear = Math.max(maxYear, year);
    }
  }
  if (!Number.isFinite(minYear)) return null;
  maxYear = Math.min(maxYear, minYear + MAX_CALENDAR_YEARS - 1);
  return { startDate: `${minYear}-01-01`, endDate: `${maxYear}-12-31` };
}

/**
 * The org calendar for the loaded tasks: the working weekdays the view already uses, minus
 * the organization's holidays. Until the holidays arrive it behaves as if there were none.
 */
export function useTaskHoursCalendar(tasks: TimelineTask[], workingDays: Iterable<string>): WorkingCalendar {
  const range = useMemo(() => calendarRangeFor(tasks), [tasks]);
  const { data } = useFetchWorkingCalendarQuery(
    { startDate: range?.startDate ?? '', endDate: range?.endDate ?? '' },
    { skip: !range }
  );
  const holidays = data?.body?.holidays;
  return useMemo(
    () => createWorkingCalendar({ workingDays, holidays: holidays ?? [] }),
    // `workingDays` is a Set that the caller memoizes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workingDays, holidays]
  );
}

export interface WorkloadDayHours {
  day: string;
  /** This member's hours on `day`, rounded to 2 decimals. */
  hours: number;
  /** false when the task has no estimate and the default estimate stands in for it. */
  estimated: boolean;
  rangeStart: string;
  rangeEnd: string;
}

/**
 * The days a member's share of a task is shown on in the Workload grid, with the hours on each.
 *
 * Every working day of the task that carries hours gets an entry, so the same task adds up to
 * the same figures as in the Schedule view. A task whose estimate is 0 has no hours to spread:
 * it keeps a single 0h entry on its first working day so it stays visible.
 * A task without an estimate (`total_minutes == null`) uses `fallbackHours` instead.
 */
export function expandTaskDays(
  task: TimelineTask,
  memberId: string,
  cal: WorkingCalendar,
  fallbackHours: number
): WorkloadDayHours[] {
  const start = day(task.start_date) ?? day(task.end_date);
  const end = day(task.end_date) ?? day(task.start_date);
  if (!start || !end) return [];

  const estimated = task.total_minutes != null;
  const minutes = estimated ? Number(task.total_minutes) || 0 : Math.max(0, fallbackHours) * 60;
  const input = toTaskHoursInput(task, { start, end }, minutes);

  const hoursByDay = taskHoursByDay(input, memberId, start, end, cal);
  const withHours = Object.entries(hoursByDay).filter(([, hours]) => hours > 1e-9);
  if (withHours.length) {
    return withHours.map(([date, hours]) => ({
      day: date,
      hours: roundHours(hours),
      estimated,
      rangeStart: start,
      rangeEnd: end,
    }));
  }

  // Nothing to spread. Keep the task visible on its first working day, if it has one.
  const firstWorkingDay = taskWorkingDays(input, cal)[0];
  return firstWorkingDay && (task.assignees ?? []).some(assignee => assignee.id === memberId)
    ? [{ day: firstWorkingDay, hours: 0, estimated, rangeStart: start, rangeEnd: end }]
    : [];
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function dayDiff(from: string, to: string): number {
  const utc = (value: string) => Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}
