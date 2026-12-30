import type { IApprovalDetail, ITimesheetGridRow } from '@/types/timesheets/timesheets.types';

export interface ReviewProject {
  projectId: string;
  projectName: string;
  projectColor: string | null;
  teamName: string | null;
  tasks: ITimesheetGridRow[];
}

/** The API's rows are already ordered by project, then task. */
export function groupByProject(grid: ITimesheetGridRow[]): ReviewProject[] {
  const projects = new Map<string, ReviewProject>();
  for (const row of grid) {
    const project = projects.get(row.projectId);
    if (project) project.tasks.push(row);
    else {
      projects.set(row.projectId, {
        projectId: row.projectId,
        projectName: row.projectName,
        projectColor: row.projectColor,
        teamName: row.teamName,
        tasks: [row],
      });
    }
  }
  return [...projects.values()];
}

type DayHoursInput = Pick<IApprovalDetail, 'days' | 'requiredSeconds' | 'countTimeOff' | 'dailySeconds'>;
type Day = IApprovalDetail['days'][number];

/** Approved leave covering the whole day. */
export const isFullLeaveDay = (day: Day, dailySeconds: number): boolean =>
  dailySeconds > 0 && day.leaveSeconds >= dailySeconds;

/**
 * The week's required time spread over its working days that are not holidays; other days ask for none.
 * When leave is taken off Required, a full leave day asks for none, a part day asks for the daily hours
 * less the leave, and the rest is spread over the remaining working days. If the part days cannot add up
 * to Required that way (a weekly override), they are scaled to it.
 */
export function dayHours({ days, requiredSeconds, countTimeOff, dailySeconds }: DayHoursInput): Record<string, number> {
  const working = days.filter(day => day.isWorkingDay && !day.isHoliday);
  const asks = Object.fromEntries(days.map(day => [day.date, 0]));
  const onLeave = countTimeOff ? [] : working.filter(day => day.leaveSeconds > 0);
  const free = working.filter(day => !onLeave.includes(day));
  const part = onLeave.filter(day => !isFullLeaveDay(day, dailySeconds));
  const partAsked = part.reduce((sum, day) => sum + dailySeconds - day.leaveSeconds, 0);
  const rest = requiredSeconds - partAsked;
  const fits = part.length === 0 || (rest >= 0 && free.length > 0);
  const scale = fits ? 1 : requiredSeconds / partAsked;

  part.forEach(day => (asks[day.date] = (dailySeconds - day.leaveSeconds) * scale));
  free.forEach(day => (asks[day.date] = fits ? rest / free.length : 0));
  return asks;
}

/** What a day adds to the week's reported time: leave only when the week counts it. */
export const dayReported = (day: Day, countTimeOff: boolean): number =>
  day.loggedSeconds + (countTimeOff ? day.leaveSeconds : 0);

/** The approved leave of the week, for information, whether or not it counts. */
export const approvedLeaveTotal = (leave: IApprovalDetail['leave']): number =>
  leave.approved.reduce((sum, item) => sum + item.seconds, 0);

/**
 * The daily Available figure (BRD 3.2.15): what the day asks for, less what is logged and, when leave
 * counts, the day's leave. Never below zero.
 */
export function availableByDay(week: DayHoursInput): Record<string, number> {
  const required = dayHours(week);
  return Object.fromEntries(
    week.days.map(day => [day.date, Math.max(0, required[day.date] - dayReported(day, week.countTimeOff))])
  );
}
