import db from "../../config/db";
import { getWeekWindow, isWeekInWindow } from "../../shared/timesheet-submit-rules";
import { computeWeekBounds, localDay, snapToWeekStart } from "../../shared/timesheet-week";
import { TimesheetSettings } from "../../shared/timesheet-week.types";
import {
  getTimesheetMemberSettings,
  getTimesheetSettings,
  getTimesheetWindowSettings,
  Queryable,
} from "./timesheet-settings.service";
import { getOrCreateTimesheet, getJoinedAt, isGuestEverywhere, resolveMemberTimezone, hasEverBeenSubmitted } from "./week.service";

/**
 * Timesheet write guard (S3). A week that is Submitted (or Approved while lock_approved is on)
 * refuses new, changed and deleted time logs.
 *
 * Rules that keep "feature off" identical to today:
 *  - No settings row, or enabled = false: nothing else runs (no timesheet query at all).
 *  - Errors are never swallowed. If the guard cannot read, the handler fails like any DB error.
 *  - No timesheets row is created for exempt members, guests, or weeks that ended before approvals
 *    were enabled.
 *
 * The guard share-locks the week's timesheet row (FOR SHARE) whatever its status. Call it inside the
 * write transaction, after the log row is locked, so a submit (which takes SELECT ... FOR UPDATE on
 * the row, see S4) waits for the write and cannot slip in between the check and the write.
 *
 * A week with no row yet would have nothing to lock, so for a person who has a timesheet the guard
 * first gets-or-creates the 'open' row (the same ON CONFLICT path as the week service: the row is
 * created the first time anyone logs into that week), then locks it. A concurrent submit either
 * waits for this transaction (and counts the log) or has already committed (and this write is 409).
 */

export type LockedTimesheetStatus = "submitted" | "approved";

/** Who a locked week belongs to, so the client can word the refusal. */
export interface LockedWeekDetails {
  ownerId: string;
  ownerName: string | null;
  /** The week is inside the owner's back and forward window, so My Timesheet can open it. */
  openable: boolean;
}

export class TimesheetLockedError extends Error {
  public readonly statusCode = 409;
  public readonly code = "TIMESHEET_LOCKED";

  constructor(
    public readonly weekStart: string,
    public readonly timesheetStatus: LockedTimesheetStatus,
    public readonly details?: LockedWeekDetails
  ) {
    super(`This week (starting ${weekStart}) is ${timesheetStatus} and cannot be changed.`);
    this.name = "TimesheetLockedError";
  }

  /** The body of the 409 response: { code, weekStart, status } and, from the guard, the week's details. */
  toBody(): { code: string; weekStart: string; status: LockedTimesheetStatus } & Partial<LockedWeekDetails> {
    return { code: this.code, weekStart: this.weekStart, status: this.timesheetStatus, ...this.details };
  }
}

const isLocked = (status: string, lockApproved: boolean): status is LockedTimesheetStatus =>
  status === "submitted" || (status === "approved" && lockApproved);

const SHARE_LOCK_WEEK_SQL = `SELECT week_start::text AS week_start, status
       FROM timesheets
      WHERE user_id = $1 AND organization_id = $2
        AND period_start <= $3::timestamptz AND period_end > $3::timestamptz
      FOR SHARE`;

/** Read only on the refusal path, so allowed writes cost no extra query. */
async function describeLockedWeek(
  client: Queryable,
  ownerId: string,
  orgId: string,
  weekStart: string,
  weekStartDay: number
): Promise<LockedWeekDetails> {
  const owner = await client.query(`SELECT name FROM users WHERE id = $1`, [ownerId]);
  const limits = await getTimesheetWindowSettings(orgId, client);
  const { timezone } = await resolveMemberTimezone(client, ownerId, process.env);
  const window = getWeekWindow(localDay(new Date(), timezone), weekStartDay, limits.backWeeks, limits.forwardWeeks);
  return {
    ownerId,
    ownerName: (owner.rows[0]?.name as string | null | undefined) ?? null,
    openable:
      isWeekInWindow(weekStart, window) ||
      (weekStart < window.earliest && (await hasEverBeenSubmitted(client, ownerId, orgId, weekStart))),
  };
}

/**
 * Throws TimesheetLockedError when `instant` falls in a locked week of this person, using the
 * timezone and period saved on the timesheet row. Share-locks that row (creating the open row first
 * when the week has none and the person has a timesheet), so call it inside the write transaction.
 */
export async function assertWeekEditable(
  userId: string,
  orgId: string,
  instant: Date | string,
  client: Queryable = db,
  settings?: TimesheetSettings
): Promise<void> {
  const loaded = settings ?? (await getTimesheetSettings(orgId, client));
  if (!loaded.enabled) return;

  // Exempt members and guests have no timesheet, so they are never locked and never get a row.
  let hasNoTimesheet: boolean | undefined;
  const exemptOrGuest = async (): Promise<boolean> => {
    if (hasNoTimesheet === undefined) {
      const member = await getTimesheetMemberSettings(orgId, userId, client);
      hasNoTimesheet = member.exempt || (await isGuestEverywhere(client, userId, orgId));
    }
    return hasNoTimesheet;
  };

  let rows = (await client.query(SHARE_LOCK_WEEK_SQL, [userId, orgId, instant])).rows;
  if (rows.length === 0) {
    if (await exemptOrGuest()) return;

    // The week the instant belongs to, in the member's timezone.
    const { timezone } = await resolveMemberTimezone(client, userId, process.env);
    const bounds = computeWeekBounds(snapToWeekStart(localDay(instant, timezone), loaded.weekStartDay), timezone);
    // A week that ended before approvals were enabled has no timesheet (it counts as approved).
    if (loaded.approvalsEnabledAt && bounds.periodEnd.getTime() <= loaded.approvalsEnabledAt.getTime()) return;
    // Nor has a week that ended before the person joined the organization.
    const joinedAt = await getJoinedAt(client, userId, orgId);
    if (joinedAt && bounds.periodEnd.getTime() <= joinedAt.getTime()) return;

    await getOrCreateTimesheet(client, userId, orgId, bounds.weekStart, timezone, bounds.periodStart, bounds.periodEnd);
    rows = (await client.query(SHARE_LOCK_WEEK_SQL, [userId, orgId, instant])).rows;
  }

  const locked = rows.find(row => isLocked(row.status as string, loaded.lockApproved));
  if (!locked) return;
  if (await exemptOrGuest()) return;

  const weekStart = locked.week_start as string;
  const details = await describeLockedWeek(client, userId, orgId, weekStart, loaded.weekStartDay);
  throw new TimesheetLockedError(weekStart, locked.status as LockedTimesheetStatus, details);
}

export interface WeekGuard {
  /** False when approvals are off for the org: assertEditable is then a no-op with no queries. */
  active: boolean;
  organizationId: string | null;
  /** Checks every instant (the old and new dates of a moved log). Null instants are skipped. */
  assertEditable(
    userId: string,
    instants: Array<Date | string | null | undefined>,
    client?: Queryable
  ): Promise<void>;
}

const INACTIVE_GUARD: WeekGuard = { active: false, organizationId: null, assertEditable: async () => undefined };

/**
 * A column to add to a query the caller already runs (it must have the team's id in scope), so the
 * "are approvals on?" answer costs no extra round trip: `SELECT ..., ${timesheetsOnColumn("p.team_id")} FROM ...`.
 * Read it as `row.timesheets_on === true` and pass it to createWeekGuard as `{ known }`.
 */
export const timesheetsOnColumn = (teamIdExpression: string): string =>
  `EXISTS (SELECT 1 FROM teams ts_team
             JOIN timesheet_settings ts_set ON ts_set.organization_id = ts_team.organization_id AND ts_set.enabled
            WHERE ts_team.id = ${teamIdExpression}) AS timesheets_on`;

/**
 * Decides whether the guard applies to this team's organization. When it does not, the caller's own
 * code runs unchanged. Without `known` this costs one query; with `known: false` (from
 * timesheetsOnColumn) it costs none.
 */
export async function createWeekGuard(
  client: Queryable,
  teamId: string | null | undefined,
  options: { known?: boolean } = {}
): Promise<WeekGuard> {
  if (!teamId || options.known === false) return INACTIVE_GUARD;
  const result = await client.query(
    `SELECT t.organization_id
       FROM teams t
       JOIN timesheet_settings ts ON ts.organization_id = t.organization_id AND ts.enabled
      WHERE t.id = $1`,
    [teamId]
  );
  const organizationId = result.rows[0]?.organization_id as string | undefined;
  if (!organizationId) return INACTIVE_GUARD;

  const settings = await getTimesheetSettings(organizationId, client);
  if (!settings.enabled) return INACTIVE_GUARD;

  return {
    active: true,
    organizationId,
    async assertEditable(userId, instants, override) {
      for (const instant of instants) {
        if (instant != null) await assertWeekEditable(userId, organizationId, instant, override ?? client, settings);
      }
    },
  };
}

/** True when the person has a running timer that started inside this week (submit must wait). */
export async function hasRunningTimerInWeek(
  userId: string,
  orgId: string,
  weekStart: string,
  client: Queryable = db
): Promise<boolean> {
  const saved = await client.query(
    `SELECT period_start, period_end FROM timesheets
      WHERE user_id = $1 AND organization_id = $2 AND week_start = $3::date`,
    [userId, orgId, weekStart]
  );
  let periodStart: Date;
  let periodEnd: Date;
  if (saved.rows[0]) {
    periodStart = new Date(saved.rows[0].period_start as string | Date);
    periodEnd = new Date(saved.rows[0].period_end as string | Date);
  } else {
    const { timezone } = await resolveMemberTimezone(client, userId, process.env);
    ({ periodStart, periodEnd } = computeWeekBounds(weekStart, timezone));
  }
  const result = await client.query(
    `SELECT EXISTS (
        SELECT 1
          FROM task_timers tt
          JOIN tasks t ON t.id = tt.task_id
          JOIN projects p ON p.id = t.project_id
          JOIN teams tm ON tm.id = p.team_id
         WHERE tt.user_id = $1 AND tm.organization_id = $2
           AND tt.start_time >= $3 AND tt.start_time < $4
     ) AS running`,
    [userId, orgId, periodStart, periodEnd]
  );
  return result.rows[0]?.running === true;
}

/** One Submitted or Approved timesheet that is about to lose time logs. */
export interface LogsDeletedPlanItem {
  timesheetId: string;
  logs: number;
  seconds: number;
}

/**
 * Step 1 of a cascade delete (task, project, user): count the logs that are about to be deleted,
 * per Submitted or Approved timesheet. Read only; call it BEFORE the delete. `logsWhere` is a fixed
 * SQL fragment over `twl` (task_work_log), `t` (tasks) and `p` (projects), never user input; its
 * values come in `params`.
 */
export async function findLogsToDelete(
  client: Queryable,
  logsWhere: string,
  params: unknown[]
): Promise<LogsDeletedPlanItem[]> {
  const result = await client.query(
    `SELECT ts.id AS timesheet_id, COUNT(*)::int AS logs, COALESCE(SUM(twl.time_spent), 0)::bigint AS seconds
       FROM task_work_log twl
       JOIN tasks t ON t.id = twl.task_id
       JOIN projects p ON p.id = t.project_id
       JOIN teams tm ON tm.id = p.team_id
       JOIN timesheets ts ON ts.user_id = twl.user_id AND ts.organization_id = tm.organization_id
                         AND ts.period_start <= twl.created_at AND ts.period_end > twl.created_at
                         AND ts.status IN ('submitted', 'approved')
      WHERE ${logsWhere}
      GROUP BY ts.id`,
    params
  );
  return result.rows.map(row => ({
    timesheetId: row.timesheet_id as string,
    logs: Number(row.logs),
    seconds: Number(row.seconds),
  }));
}

/**
 * Step 2: write one logs_deleted event per affected timesheet. Call it only AFTER the delete has
 * succeeded, so a failed delete leaves no event. Never blocks anything.
 */
export async function recordLogsDeleted(
  client: Queryable,
  plan: LogsDeletedPlanItem[],
  actorId: string | null
): Promise<number> {
  for (const item of plan) {
    await client.query(
      `INSERT INTO timesheet_events (timesheet_id, action, actor_id, comment)
       VALUES ($1, 'logs_deleted', $2, $3)`,
      [item.timesheetId, actorId, `${item.logs} time log(s), ${item.seconds} seconds, deleted with their task or project`]
    );
  }
  return plan.length;
}
