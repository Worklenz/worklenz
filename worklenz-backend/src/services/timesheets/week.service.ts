import db from "../../config/db";
import { HolidayRow, LeaveRow, TimesheetRowSummary, TimesheetStatus, UserWeekHours, WorkLogRow } from "../../shared/timesheet-week.types";
import { computeWeekBounds, computeWeekHours, isValidTimezone, snapToWeekStart } from "../../shared/timesheet-week";
import { getTimesheetMemberSettings, getTimesheetSettings, Queryable } from "./timesheet-settings.service";

/**
 * Week service (S2). Everything is keyed on (user_id, organization_id), never team_member_id:
 * one person has one timesheet per organization per week, however many teams they are in.
 */

export interface WeekServiceDeps {
  db?: Queryable;
  /** Environment, for TIMESHEET_DEFAULT_TZ. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** False reads a week without creating its row (the approver views). Defaults to true. */
  createRow?: boolean;
}

const LEAVE_PADDING_DAYS = 1;

/** TIMESHEET_DEFAULT_TZ when it names a real zone, else UTC. */
export function getDefaultTimezone(env: Record<string, string | undefined> = process.env): string {
  const configured = env.TIMESHEET_DEFAULT_TZ?.trim();
  return isValidTimezone(configured) ? configured : "UTC";
}

export async function resolveMemberTimezone(
  client: Queryable,
  userId: string,
  env: Record<string, string | undefined>
): Promise<{ timezone: string; isDefault: boolean }> {
  const result = await client.query(
    `SELECT tz.name AS timezone
       FROM users u
       LEFT JOIN timezones tz ON tz.id = u.timezone_id
      WHERE u.id = $1`,
    [userId]
  );
  const name = result.rows[0]?.timezone as string | null | undefined;
  return isValidTimezone(name) ? { timezone: name, isDefault: false } : { timezone: getDefaultTimezone(env), isDefault: true };
}

/** A guest in every one of the person's active teams in the org. No active team means not a guest. */
export async function isGuestEverywhere(client: Queryable, userId: string, orgId: string): Promise<boolean> {
  const result = await client.query(
    `SELECT COUNT(*)::int AS active_teams, COUNT(*) FILTER (WHERE tm.is_guest)::int AS guest_teams
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
      WHERE tm.user_id = $1 AND t.organization_id = $2 AND tm.active IS NOT FALSE`,
    [userId, orgId]
  );
  const row = result.rows[0];
  const active = Number(row?.active_teams ?? 0);
  return active > 0 && Number(row?.guest_teams ?? 0) === active;
}

/** When the person joined the organization: their earliest active membership. Null without one (an owner in no team). */
export async function getJoinedAt(client: Queryable, userId: string, orgId: string): Promise<Date | null> {
  const result = await client.query(
    `SELECT MIN(tm.created_at) AS joined_at
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
      WHERE tm.user_id = $1 AND t.organization_id = $2 AND tm.active IS NOT FALSE`,
    [userId, orgId]
  );
  const joinedAt = result.rows[0]?.joined_at;
  return joinedAt ? new Date(joinedAt as string | Date) : null;
}

const toSummary = (row: Record<string, unknown>): TimesheetRowSummary => ({
  id: row.id as string,
  status: row.status as TimesheetStatus,
  version: Number(row.version),
  submittedAt: row.submitted_at ? new Date(row.submitted_at as string | Date) : null,
  decidedAt: row.decided_at ? new Date(row.decided_at as string | Date) : null,
});

const TIMESHEET_COLUMNS = "id, status, version, submitted_at, decided_at, timezone, period_start, period_end";

async function findTimesheet(client: Queryable, userId: string, orgId: string, weekStart: string) {
  const result = await client.query(
    `SELECT ${TIMESHEET_COLUMNS} FROM timesheets
      WHERE user_id = $1 AND organization_id = $2 AND week_start = $3::date`,
    [userId, orgId, weekStart]
  );
  return result.rows[0];
}

/** True when this week was submitted at any time. Such a week opens for its owner at any age. */
export async function hasEverBeenSubmitted(client: Queryable, userId: string, orgId: string, weekStart: string): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM timesheets ts
       JOIN timesheet_events e ON e.timesheet_id = ts.id AND e.action IN ('submitted', 'resubmitted')
      WHERE ts.user_id = $1 AND ts.organization_id = $2 AND ts.week_start = $3::date
      LIMIT 1`,
    [userId, orgId, weekStart]
  );
  return result.rows.length > 0;
}

/**
 * Get-or-create the row. Two concurrent callers end with one row: the loser's INSERT does nothing
 * (ON CONFLICT) and it reads the winner's row.
 */
export async function getOrCreateTimesheet(
  client: Queryable,
  userId: string,
  orgId: string,
  weekStart: string,
  timezone: string,
  periodStart: Date,
  periodEnd: Date
) {
  const inserted = await client.query(
    `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end)
     VALUES ($1, $2, $3::date, $4, $5, $6)
     ON CONFLICT (user_id, organization_id, week_start) DO NOTHING
     RETURNING ${TIMESHEET_COLUMNS}`,
    [userId, orgId, weekStart, timezone, periodStart, periodEnd]
  );
  return inserted.rows[0] ?? (await findTimesheet(client, userId, orgId, weekStart));
}

/**
 * The week that contains `day` (any YYYY-MM-DD), for one person in one organization.
 * Creates the timesheets row lazily (unless deps.createRow is false). Returns `hasTimesheet: false` when approvals are off for the
 * org, or the person is exempt or a guest everywhere.
 */
export async function getUserWeekHours(
  userId: string,
  orgId: string,
  day: string,
  deps: WeekServiceDeps = {}
): Promise<UserWeekHours> {
  const client = deps.db ?? db;
  const env = deps.env ?? process.env;

  const settings = await getTimesheetSettings(orgId, client);
  if (!settings.enabled) return { hasTimesheet: false, reason: "disabled" };

  const member = await getTimesheetMemberSettings(orgId, userId, client);
  if (member.exempt) return { hasTimesheet: false, reason: "exempt" };
  if (await isGuestEverywhere(client, userId, orgId)) return { hasTimesheet: false, reason: "guest" };

  const weekStart = snapToWeekStart(day, settings.weekStartDay);
  const existing = await findTimesheet(client, userId, orgId, weekStart);
  const current = await resolveMemberTimezone(client, userId, env);

  // A saved week keeps the zone and period it was created with, so a later timezone change
  // applies from the next week only.
  const timezone = existing ? (existing.timezone as string) : current.timezone;
  const bounds = computeWeekBounds(weekStart, timezone);
  if (existing) {
    bounds.periodStart = new Date(existing.period_start as string | Date);
    bounds.periodEnd = new Date(existing.period_end as string | Date);
  }

  const [orgRow, workingDaysRow, holidays, logs, leave] = await Promise.all([
    client.query("SELECT hours_per_day FROM organizations WHERE id = $1", [orgId]),
    client.query(
      `SELECT monday, tuesday, wednesday, thursday, friday, saturday, sunday
         FROM organization_working_days WHERE organization_id = $1`,
      [orgId]
    ),
    client.query(
      `SELECT date::text AS date, is_recurring, name
         FROM organization_holidays
        WHERE organization_id = $1
          AND (date BETWEEN $2::date AND $3::date
               OR (is_recurring AND to_char(date, 'MM-DD') = ANY($4::text[])))`,
      [orgId, bounds.weekStart, bounds.weekEnd, bounds.days.map(d => d.slice(5))]
    ),
    // Logs of every team in the org, dated by created_at. Does not depend on team_members.active.
    client.query(
      `SELECT twl.created_at, twl.time_spent
         FROM task_work_log twl
         JOIN tasks t ON t.id = twl.task_id
         JOIN projects p ON p.id = t.project_id
         JOIN teams tm ON tm.id = p.team_id
        WHERE twl.user_id = $1 AND tm.organization_id = $2
          AND twl.created_at >= $3 AND twl.created_at < $4`,
      [userId, orgId, bounds.periodStart, bounds.periodEnd]
    ),
    // Leave of every one of the person's team_member rows in the org. A little padding on both
    // sides; the day expansion clamps to the week.
    client.query(
      `SELECT mto.start_date, mto.end_date, mto.is_full_day, mto.hours_off, mto.status
         FROM member_time_off mto
         JOIN team_members tmb ON tmb.id = mto.team_member_id
         JOIN teams tm ON tm.id = tmb.team_id
        WHERE tmb.user_id = $1 AND tm.organization_id = $2
          AND mto.status IN ('approved', 'pending')
          AND mto.end_date >= $3::timestamptz - INTERVAL '${LEAVE_PADDING_DAYS} day'
          AND mto.start_date < $4::timestamptz + INTERVAL '${LEAVE_PADDING_DAYS} day'`,
      [userId, orgId, bounds.periodStart, bounds.periodEnd]
    ),
  ]);

  const hoursPerDay = orgRow.rows[0]?.hours_per_day != null ? Number(orgRow.rows[0].hours_per_day) : 8;
  const flags = workingDaysRow.rows[0] ?? {
    monday: true, tuesday: true, wednesday: true, thursday: true, friday: true, saturday: false, sunday: false,
  };
  const workingDays = Object.keys(flags).filter(name => flags[name] === true);

  const week = computeWeekHours({
    bounds,
    hoursPerDay,
    workingDays,
    holidayRows: holidays.rows.map((row): HolidayRow => ({
      date: row.date as string,
      isRecurring: row.is_recurring === true,
      name: row.name as string,
    })),
    logs: logs.rows.map((row): WorkLogRow => ({
      createdAt: row.created_at as Date | string,
      seconds: Number(row.time_spent),
    })),
    leave: leave.rows.map((row): LeaveRow => ({
      startDate: row.start_date as Date | string,
      endDate: row.end_date as Date | string,
      isFullDay: row.is_full_day !== false,
      hoursOff: row.hours_off == null ? null : Number(row.hours_off),
      status: row.status === "pending" ? "pending" : "approved",
    })),
    weeklyHours: member.weeklyHoursOverride ?? settings.weeklyHours,
    countTimeOff: settings.countTimeOff,
    strictSubmit: settings.strictSubmit,
  });

  // Weeks that ended before approvals were enabled count as approved. The week containing the
  // enable date is the first timesheet week, so it is not skipped.
  const preApprovals = settings.approvalsEnabledAt !== null && bounds.periodEnd.getTime() <= settings.approvalsEnabledAt.getTime();
  // Nor does a week that ended before the person joined, unless it was already worked on: a person who
  // left and came back keeps the history of their old weeks.
  const joinedAt = await getJoinedAt(client, userId, orgId);
  const beforeJoining =
    joinedAt !== null &&
    bounds.periodEnd.getTime() <= joinedAt.getTime() &&
    (!existing || (existing.status === "open" && !(await hasEverBeenSubmitted(client, userId, orgId, weekStart))));

  const notNeeded = preApprovals || beforeJoining;
  let row = notNeeded ? undefined : existing;
  if (!row && !notNeeded && deps.createRow !== false) {
    row = await getOrCreateTimesheet(client, userId, orgId, weekStart, timezone, bounds.periodStart, bounds.periodEnd);
  }

  return {
    hasTimesheet: true,
    weekStart: bounds.weekStart,
    weekEnd: bounds.weekEnd,
    periodStart: bounds.periodStart,
    periodEnd: bounds.periodEnd,
    timezone,
    timezoneIsDefault: current.isDefault,
    preApprovals,
    beforeJoining,
    timesheet: row ? toSummary(row) : null,
    ...week,
  };
}

/** Exposed so callers and tests can ask for the week a day belongs to without a database. */
export const weekStartFor = (day: string, weekStartDay: number): string => snapToWeekStart(day, weekStartDay);

