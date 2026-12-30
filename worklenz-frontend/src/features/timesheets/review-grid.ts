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

type AvailableInput = Pick<IApprovalDetail, 'days' | 'requiredSeconds' | 'leaveSeconds'>;

/** The week's required time spread over its working days that are not holidays; other days ask for none. */
export function dayHours({ days, requiredSeconds }: Pick<AvailableInput, 'days' | 'requiredSeconds'>): Record<string, number> {
  const working = days.filter(day => day.isWorkingDay && !day.isHoliday);
  const perDay = working.length > 0 ? requiredSeconds / working.length : 0;
  return Object.fromEntries(days.map(day => [day.date, working.includes(day) ? perDay : 0]));
}

/** What a day adds to the week's reported time: leave only when the week counts it. */
export const dayReported = (day: AvailableInput['days'][number], weekLeaveSeconds: number): number =>
  day.loggedSeconds + (weekLeaveSeconds > 0 ? day.leaveSeconds : 0);

/**
 * The daily Available figure (BRD 3.2.15): the week's required time spread over its working days that are
 * not holidays, less what is logged and, when leave counts, the day's leave. Never below zero.
 */
export function availableByDay({
  days,
  requiredSeconds,
  leaveSeconds,
}: AvailableInput): Record<string, number> {
  const required = dayHours({ days, requiredSeconds });
  return Object.fromEntries(days.map(day => [day.date, Math.max(0, required[day.date] - dayReported(day, leaveSeconds))]));
}
