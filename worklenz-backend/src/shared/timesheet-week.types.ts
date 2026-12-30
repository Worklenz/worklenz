/** Types for the timesheet week service (S2). Days are `YYYY-MM-DD`; amounts are whole seconds. */

export type TimesheetStatus = "open" | "submitted" | "approved" | "rejected";

export type NoTimesheetReason = "disabled" | "exempt" | "guest";

/** timesheet_settings, camelCased, with the S1 column defaults when the org has no row. */
export interface TimesheetSettings {
  enabled: boolean;
  approvalsEnabledAt: Date | null;
  weekStartDay: number;
  weeklyHours: number | null;
  countTimeOff: boolean;
  strictSubmit: boolean;
  /** When false, approved weeks stay editable. Submitted weeks are always locked. */
  lockApproved: boolean;
}

export interface TimesheetMemberSettings {
  weeklyHoursOverride: number | null;
  exempt: boolean;
}

export interface WeekBounds {
  weekStart: string;
  /** The last local day of the week (inclusive). */
  weekEnd: string;
  days: string[];
  /** Start of the first local day. */
  periodStart: Date;
  /** Exclusive end: the start of the day after the last local day. */
  periodEnd: Date;
  timezone: string;
}

export interface HolidayRow {
  date: string;
  isRecurring: boolean;
  name: string;
}

export interface WorkLogRow {
  createdAt: Date | string;
  seconds: number;
}

export interface LeaveRow {
  /** Plain calendar days (`YYYY-MM-DD`), read as capacity reads them. Never converted between time zones. */
  startDate: string;
  endDate: string;
  isFullDay: boolean;
  hoursOff: number | null;
  status: "approved" | "pending";
}

export interface WeekHoursInput {
  bounds: WeekBounds;
  hoursPerDay: number;
  /** Weekday names such as "monday". */
  workingDays: string[];
  holidayRows: HolidayRow[];
  logs: WorkLogRow[];
  leave: LeaveRow[];
  /** Member override, else timesheet_settings.weekly_hours, else null (hours_per_day x working days). */
  weeklyHours: number | null;
  countTimeOff: boolean;
  strictSubmit: boolean;
}

export interface DayHours {
  date: string;
  isWorkingDay: boolean;
  isHoliday: boolean;
  holidayName: string | null;
  loggedSeconds: number;
  /** Approved leave on this day (larger value across team rows), before count_time_off is applied. */
  leaveSeconds: number;
}

export interface PendingLeaveDay {
  date: string;
  seconds: number;
}

/** What Required is made of: base - holidays - leave, before the floor at zero. */
export interface RequiredBreakdown {
  baseSeconds: number;
  holidaySeconds: number;
  /** Approved leave taken off Required (0 when count_time_off is on). */
  leaveSeconds: number;
}

export interface WeekHours {
  countTimeOff: boolean;
  /** One working day (the organization's hours per day). Leave of this much is a full day. */
  dailySeconds: number;
  requiredBreakdown: RequiredBreakdown;
  days: DayHours[];
  holidays: Array<{ date: string; name: string }>;
  requiredSeconds: number;
  loggedSeconds: number;
  /** Approved leave in the week that is counted as reported (0 when count_time_off is off). */
  leaveSeconds: number;
  pendingLeave: PendingLeaveDay[];
  reportedSeconds: number;
  /** required - reported. Negative when the week is over. */
  availableSeconds: number;
  canSubmit: boolean;
  strictSubmit: boolean;
}

export interface TimesheetRowSummary {
  id: string;
  status: TimesheetStatus;
  version: number;
  submittedAt: Date | null;
  decidedAt: Date | null;
}

export type UserWeekHours =
  | { hasTimesheet: false; reason: NoTimesheetReason }
  | ({
      hasTimesheet: true;
      weekStart: string;
      weekEnd: string;
      periodStart: Date;
      periodEnd: Date;
      timezone: string;
      /** True when the member has no timezone and TIMESHEET_DEFAULT_TZ (or UTC) was used. */
      timezoneIsDefault: boolean;
      /** The week ended before approvals were enabled: reported as approved, no row is created. */
      preApprovals: boolean;
      /** The week ended before the person joined the organization: no timesheet is needed. */
      beforeJoining: boolean;
      timesheet: TimesheetRowSummary | null;
    } & WeekHours);
