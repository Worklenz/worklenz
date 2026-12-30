/** GET /api/v1/timesheets/me/capabilities. The only source of timesheet visibility in the UI. */
export interface IComplianceCounts {
  /** Distinct people. */
  members: number;
  /** One per member per week. */
  due: number;
  onTime: number;
  late: number;
  missing: number;
  approved: number;
  rejected: number;
  /** Latest submission to the decision, auto-approvals excluded. */
  approvalLagSeconds: number | null;
}

export interface IComplianceReport {
  /** First day of the first and of the last week reported. */
  from: string;
  to: string;
  scope: 'organization' | 'reports';
  teams: (IComplianceCounts & { teamId: string; name: string })[];
  total: IComplianceCounts;
}

export interface ITimesheetCapabilities {
  /** Present only while reports count approved time only. */
  reportsApprovedOnly?: boolean;
  hasTimesheet: boolean;
  isApprover: boolean;
  canManageApprovers: boolean;
  isOrgAdmin: boolean;
  /** True when the plan does not include approvals. */
  approvalsLocked: boolean;
  /** Why there is no timesheet. Present only when hasTimesheet is false. */
  reason?: NoTimesheetReason;
}

export type NoTimesheetReason = 'disabled' | 'exempt' | 'guest' | 'no_organization';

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

export interface ITimesheetApprover {
  id: string;
  name: string | null;
  avatarUrl: string | null;
}

/** Who approved or rejected the week. `auto` means nobody else could, so there is no name. */
export interface ITimesheetDecision {
  auto: boolean;
  by: string | null;
  byId: string | null;
  avatarUrl: string | null;
  at: string;
}

export interface ITimesheetRejection {
  reason: string | null;
  by: string | null;
  byId: string | null;
  at: string | null;
}

export interface ITimesheetEvent {
  id: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  comment: string | null;
  at: string;
  /** An approval of a week with hours missing. */
  short?: boolean;
  /** A reminder the deadline job sent. */
  auto?: boolean;
  recipient?: 'member' | 'approvers';
}

export interface IRejectedWeek {
  weekStart: string;
  weekEnd: string;
  by: string | null;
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

/** What Required is made of: base - holidays - leave. Leave is 0 while it counts as reported time. */
export interface IRequiredBreakdown {
  baseSeconds: number;
  holidaySeconds: number;
  leaveSeconds: number;
}

/** How a week treats leave. Sent with both week replies. */
export interface IWeekLeaveRules {
  /** Leave counts as reported time. When false it is taken off Required instead. */
  countTimeOff: boolean;
  /** One working day. Approved leave of this much is a full day. */
  dailySeconds: number;
  requiredBreakdown: IRequiredBreakdown;
}

/** GET /api/v1/timesheets/my?week=. Every number is in seconds. */
export interface IMyTimesheetWeek extends IWeekLeaveRules {
  weekStart: string;
  weekEnd: string;
  timezone: string;
  timezoneIsDefault: boolean;
  status: TimesheetStatus;
  version: number | null;
  /** The week is from before approvals were turned on. */
  preApprovals: boolean;
  /** The week ended before the person joined the organization. */
  beforeJoining?: boolean;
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
  submittedAt: string | null;
  submitNote: string | null;
  /** Set only while the week is rejected. */
  rejection: ITimesheetRejection | null;
  decision: ITimesheetDecision | null;
  approvers: ITimesheetApprover[];
  /** ISO 8601 with the member's UTC offset. */
  submitDueAt: string;
  overdue: boolean;
  /** Rejected weeks the person can still open, newest first. */
  rejectedWeeks: IRejectedWeek[];
  events: ITimesheetEvent[];
  window: ITimesheetWindow;
  generatedAt: string;
}

/** The error body the timesheet routes return (`body.code`). */
export interface ITimesheetErrorBody {
  code?: string;
}

/** One member in GET /api/v1/timesheets/approvals?week=. */
export interface IApprovalRow {
  member: ITimesheetApprover;
  /** Null until the week has a saved row; such a week has no detail view. */
  timesheetId: string | null;
  status: TimesheetStatus;
  version: number | null;
  requiredSeconds: number;
  reportedSeconds: number;
  availableSeconds: number;
  /** Submitted with hours missing. */
  short: boolean;
  submittedAt: string | null;
  decision: ITimesheetDecision | null;
  /** Submitted again after a rejection. */
  resubmitted: boolean;
  submitDueAt: string;
  overdue: boolean;
  /** False when the member cannot open the week, so a reminder would be no use. */
  remindable: boolean;
  lastRemindedAt: string | null;
  remindedToday: boolean;
}

export interface IApprovalQueue {
  weekStart: string;
  teams: { id: string; name: string }[];
  counts: Record<TimesheetStatus, number>;
  rows: IApprovalRow[];
  /** `earliest` is further back for Owners and Admins; `backEarliest` is the ordinary back window. */
  window: { earliest: string; latest: string; backEarliest: string };
}

/** GET /api/v1/timesheets/approvals/:timesheetId */
export interface IApprovalDetail extends IWeekLeaveRules {
  timesheetId: string;
  member: ITimesheetApprover;
  weekStart: string;
  weekEnd: string;
  status: TimesheetStatus;
  version: number;
  requiredSeconds: number;
  loggedSeconds: number;
  leaveSeconds: number;
  reportedSeconds: number;
  availableSeconds: number;
  short: boolean;
  submittedAt: string | null;
  submitNote: string | null;
  previousRejection: { reason: string; by: string | null; at: string | null } | null;
  decision: ITimesheetDecision | null;
  approvers: ITimesheetApprover[];
  events: ITimesheetEvent[];
  days: ITimesheetDay[];
  holidays: ITimesheetHoliday[];
  leave: { approved: ILeaveDay[]; pending: ILeaveDay[] };
  grid: ITimesheetGridRow[];
  showTeamLabel: boolean;
}

/** What an approval sends: the version and the totals on the approver's screen. */
export interface IApproveItem {
  id: string;
  version: number;
  requiredSeconds: number;
  reportedSeconds: number;
}

/** The body of a refused approver action, also one item of a list reply. */
export interface IApprovalRefusal {
  code?: string;
  status?: TimesheetStatus;
  decidedBy?: string | null;
  decidedAt?: string | null;
  auto?: boolean;
  missingSeconds?: number;
}

export type IBulkResult = IApprovalRefusal & { id: string; ok: boolean };
export type IRemindResult = IApprovalRefusal & { userId: string; ok: boolean };


export interface ITimesheetSettings {
  enabled: boolean;
  weekStartDay: number;
  /** Null: hours per day times working days. */
  weeklyHours: number | null;
  countTimeOff: boolean;
  strictSubmit: boolean;
  submitDeadlineOffsetMin: number;
  approvalDeadlineOffsetMin: number;
  backWeeks: number;
  forwardWeeks: number;
  maxOptionalApprovers: number;
  emailEnabled: boolean;
  emailOnApprove: boolean;
  autoRemindMembers: boolean;
  autoRemindApprovers: boolean;
  lockApproved: boolean;
  reportsApprovedOnly: boolean;
}

/** GET /api/v1/timesheets/settings. */
export interface ITimesheetSettingsReply {
  approvalsLocked: boolean;
  settings: ITimesheetSettings;
  approvalsEnabledAt: string | null;
  weekStartLocked: boolean;
  computedWeeklyHours: number;
}

export interface IMemberSetting {
  userId: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
  weeklyHoursOverride: number | null;
  exempt: boolean;
}

export interface IMemberSettingsPage {
  total: number;
  page: number;
  pageSize: number;
  members: IMemberSetting[];
}

export interface IMemberSettingUpdate {
  userId: string;
  weeklyHoursOverride?: number | null;
  exempt?: boolean;
}

export interface IApproverPerson {
  id: string;
  name: string | null;
  avatarUrl: string | null;
}

/** One member the caller manages. `fallback` is filled only when there is no Team Lead. */
export interface IApproverMember {
  user: IApproverPerson;
  mandatory: IApproverPerson[];
  fallback: IApproverPerson[];
  optional: IApproverPerson[];
  /** Who the caller may still add for this member; the persons are in the list's `people`. */
  candidateIds: string[];
}

/** GET /api/v1/timesheets/approvers. */
export interface IApproverList {
  max: number;
  people: IApproverPerson[];
  members: IApproverMember[];
}
