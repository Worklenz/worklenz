/** GET /api/v1/timesheets/me/capabilities. The only source of timesheet visibility in the UI. */
export interface ITimesheetCapabilities {
  hasTimesheet: boolean;
  isApprover: boolean;
  canManageApprovers: boolean;
  isOrgAdmin: boolean;
  /** True when the plan does not include approvals. */
  approvalsLocked: boolean;
}

export type TimesheetStatus = 'open' | 'submitted' | 'approved' | 'rejected';

/** The back and forward limits for the current person. `previous` and `next` are null at the edges. */
export interface ITimesheetWindow {
  earliest: string;
  latest: string;
  currentWeekStart: string;
  previous: string | null;
  next: string | null;
}

export interface ITimesheetDay {
  date: string;
  isWorkingDay: boolean;
  isHoliday: boolean;
  holidayName: string | null;
  loggedSeconds: number;
  leaveSeconds: number;
}

export interface ITimesheetHoliday {
  date: string;
  name: string;
}

/** One of the person's own time entries. */
export interface ITimesheetLogEntry {
  id: string;
  /** The day it counts on (YYYY-MM-DD, member's timezone). */
  date: string;
  /** ISO 8601 with the member's UTC offset. */
  start: string;
  end: string;
  seconds: number;
  description: string | null;
}

/**
 * Body of POST and PATCH /api/v1/timesheets/my/entries. `start` and `end` without an offset are the
 * member's local time. A PATCH leaves out what does not change.
 */
export interface IEntryInput {
  taskId?: string;
  start?: string;
  end?: string;
  seconds?: number;
  description?: string;
}

export interface ITimesheetGridRow {
  taskId: string;
  taskName: string;
  billable: boolean;
  projectId: string;
  projectName: string;
  projectColor: string | null;
  teamId: string;
  teamName: string | null;
  seconds: Record<string, number>;
  entries: Record<string, number>;
  logs: ITimesheetLogEntry[];
  totalSeconds: number;
}

export interface ILeaveDay {
  date: string;
  seconds: number;
}

export interface ICanSubmit {
  allowed: boolean;
  /** FUTURE_WEEK means the week has not started, so the grid is read-only. */
  code: string | null;
  message: string | null;
}

export interface ICellInput {
  taskId: string;
  date: string;
  /** Whole minutes, 0 to 86400. 0 clears the cell. */
  seconds: number;
}

export interface ICellResult {
  taskId: string;
  date: string;
  ok: boolean;
  status: number;
  seconds?: number;
  code?: string;
  message?: string;
}

/** PUT /api/v1/timesheets/my/:week/cells */
export interface ISaveCellsResponse {
  weekStart: string;
  results: ICellResult[];
  allSaved: boolean;
}

/** GET /api/v1/timesheets/my?week=. Every number is in seconds. */
export interface IMyTimesheetWeek {
  weekStart: string;
  weekEnd: string;
  timezone: string;
  timezoneIsDefault: boolean;
  status: TimesheetStatus;
  version: number | null;
  editable: boolean;
  requiredSeconds: number;
  loggedSeconds: number;
  leaveSeconds: number;
  reportedSeconds: number;
  availableSeconds: number;
  strictSubmit: boolean;
  days: ITimesheetDay[];
  holidays: ITimesheetHoliday[];
  grid: ITimesheetGridRow[];
  showTeamLabel: boolean;
  leave: { approved: ILeaveDay[]; pending: ILeaveDay[] };
  canSubmit: ICanSubmit;
  window: ITimesheetWindow;
  generatedAt: string;
}

/** The error body the timesheet routes return (`body.code`). */
export interface ITimesheetErrorBody {
  code?: string;
}
