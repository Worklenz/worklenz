import db from "../../config/db";
import { TimesheetMemberSettings, TimesheetSettings } from "../../shared/timesheet-week.types";

/** The slice of a pg Pool or client the timesheet services need. Lets tests pass their own pool. */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Defaults match the timesheet_settings column defaults (S1), so an org with no row behaves as "off". */
export const DEFAULT_TIMESHEET_SETTINGS: TimesheetSettings = {
  enabled: false,
  approvalsEnabledAt: null,
  weekStartDay: 1,
  weeklyHours: null,
  countTimeOff: true,
  strictSubmit: false,
  lockApproved: true,
};

const toNumberOrNull = (value: unknown): number | null => (value == null ? null : Number(value));

/** The one way timesheet code reads org settings. */
export async function getTimesheetSettings(orgId: string, client: Queryable = db): Promise<TimesheetSettings> {
  const result = await client.query(
    `SELECT enabled, approvals_enabled_at, week_start_day, weekly_hours, count_time_off, strict_submit, lock_approved
       FROM timesheet_settings
      WHERE organization_id = $1`,
    [orgId]
  );
  const row = result.rows[0];
  if (!row) return { ...DEFAULT_TIMESHEET_SETTINGS };
  return {
    enabled: row.enabled === true,
    approvalsEnabledAt: row.approvals_enabled_at ? new Date(row.approvals_enabled_at as string | Date) : null,
    weekStartDay: Number(row.week_start_day),
    weeklyHours: toNumberOrNull(row.weekly_hours),
    countTimeOff: row.count_time_off !== false,
    strictSubmit: row.strict_submit === true,
    lockApproved: row.lock_approved !== false,
  };
}

/**
 * The week window and the submission deadline. Their own query, so the shared settings read (used on every
 * write path) is unchanged.
 */
export interface TimesheetWindowSettings {
  backWeeks: number;
  forwardWeeks: number;
  /** Minutes after the week's end. The default, -1, is 23:59 on its last day. */
  submitDeadlineOffsetMin: number;
}

export async function getTimesheetWindowSettings(orgId: string, client: Queryable = db): Promise<TimesheetWindowSettings> {
  const result = await client.query(
    `SELECT back_weeks, forward_weeks, submit_deadline_offset_min FROM timesheet_settings WHERE organization_id = $1`,
    [orgId]
  );
  const row = result.rows[0];
  return {
    backWeeks: row?.back_weeks == null ? 3 : Number(row.back_weeks),
    forwardWeeks: row?.forward_weeks == null ? 3 : Number(row.forward_weeks),
    submitDeadlineOffsetMin: row?.submit_deadline_offset_min == null ? -1 : Number(row.submit_deadline_offset_min),
  };
}

/** How many optional approvers one member may have. The column default is 3. */
export async function getMaxOptionalApprovers(orgId: string, client: Queryable = db): Promise<number> {
  const result = await client.query(
    `SELECT max_optional_approvers FROM timesheet_settings WHERE organization_id = $1`,
    [orgId]
  );
  const value = result.rows[0]?.max_optional_approvers;
  return value == null ? 3 : Number(value);
}

export async function getTimesheetMemberSettings(
  orgId: string,
  userId: string,
  client: Queryable = db
): Promise<TimesheetMemberSettings> {
  const result = await client.query(
    `SELECT weekly_hours_override, exempt
       FROM timesheet_member_settings
      WHERE organization_id = $1 AND user_id = $2`,
    [orgId, userId]
  );
  const row = result.rows[0];
  return {
    weeklyHoursOverride: row ? toNumberOrNull(row.weekly_hours_override) : null,
    exempt: row ? row.exempt === true : false,
  };
}
