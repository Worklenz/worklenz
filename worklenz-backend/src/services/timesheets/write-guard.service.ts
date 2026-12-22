import db from "../../config/db";
import { computeWeekBounds } from "../../shared/timesheet-week";
import { TimesheetSettings } from "../../shared/timesheet-week.types";
import {
  getTimesheetMemberSettings,
  getTimesheetSettings,
  Queryable,
} from "./timesheet-settings.service";
import { isGuestEverywhere, resolveMemberTimezone } from "./week.service";

/**
 * Timesheet write guard (S3). A week that is Submitted (or Approved while lock_approved is on)
 * refuses new, changed and deleted time logs.
 *
 * Rules that keep "feature off" identical to today:
 *  - No settings row, or enabled = false: nothing else runs (no timesheet query at all).
 *  - Errors are never swallowed. If the guard cannot read, the handler fails like any DB error.
 *  - Nothing here creates a timesheets row. A week with no row is open.
 *
 * The locked-row read uses FOR SHARE. Call it inside the write transaction, after the log row is
 * locked, so a submit (which must take SELECT ... FOR UPDATE on the timesheet row, see S4) waits
 * for the write and cannot slip in between the check and the write. A week with no row yet has
 * nothing to lock; a submit creates the row first, so a write already in flight is not seen by it.
 */

export type LockedTimesheetStatus = "submitted" | "approved";

export class TimesheetLockedError extends Error {
  public readonly statusCode = 409;
  public readonly code = "TIMESHEET_LOCKED";

  constructor(
    public readonly weekStart: string,
    public readonly timesheetStatus: LockedTimesheetStatus
  ) {
    super(`This week (starting ${weekStart}) is ${timesheetStatus} and cannot be changed.`);
    this.name = "TimesheetLockedError";
  }

  /** The body of the 409 response: { code, weekStart, status }. */
  toBody(): { code: string; weekStart: string; status: LockedTimesheetStatus } {
    return { code: this.code, weekStart: this.weekStart, status: this.timesheetStatus };
  }
}

const isLocked = (status: string, lockApproved: boolean): status is LockedTimesheetStatus =>
  status === "submitted" || (status === "approved" && lockApproved);

/**
 * Throws TimesheetLockedError when `instant` falls in a locked week of this person, using the
 * timezone and period saved on the timesheet row. Read only. The row is share-locked whatever its
 * status, so a submit of an open week also waits for a write that is already in flight.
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

  const result = await client.query(
    `SELECT week_start::text AS week_start, status
       FROM timesheets
      WHERE user_id = $1 AND organization_id = $2
        AND period_start <= $3::timestamptz AND period_end > $3::timestamptz
      FOR SHARE`,
    [userId, orgId, instant]
  );
  const locked = result.rows.find(row => isLocked(row.status as string, loaded.lockApproved));
  if (!locked) return;

  // Exempt members and guests have no timesheet, so they are never locked.
  const member = await getTimesheetMemberSettings(orgId, userId, client);
  if (member.exempt || (await isGuestEverywhere(client, userId, orgId))) return;

  throw new TimesheetLockedError(locked.week_start as string, locked.status as LockedTimesheetStatus);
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

/**
 * Before a cascade delete (task, project, user): record a logs_deleted event on every Submitted or
 * Approved timesheet that is about to lose logs. Never blocks the delete. `logsWhere` is a fixed
 * SQL fragment over `twl` (task_work_log), `t` (tasks) and `p` (projects), never user input; its
 * values come in `params`.
 */
export async function recordLogsDeleted(
  client: Queryable,
  logsWhere: string,
  params: unknown[],
  actorId: string | null
): Promise<number> {
  const actorPlaceholder = `$${params.length + 1}`;
  const result = await client.query(
    `WITH doomed AS (
        SELECT twl.user_id, tm.organization_id, twl.created_at, twl.time_spent
          FROM task_work_log twl
          JOIN tasks t ON t.id = twl.task_id
          JOIN projects p ON p.id = t.project_id
          JOIN teams tm ON tm.id = p.team_id
         WHERE ${logsWhere}
     ), hit AS (
        SELECT ts.id, COUNT(*)::int AS logs, COALESCE(SUM(d.time_spent), 0)::bigint AS seconds
          FROM doomed d
          JOIN timesheets ts ON ts.user_id = d.user_id AND ts.organization_id = d.organization_id
                            AND ts.period_start <= d.created_at AND ts.period_end > d.created_at
                            AND ts.status IN ('submitted', 'approved')
         GROUP BY ts.id
     )
     INSERT INTO timesheet_events (timesheet_id, action, actor_id, comment)
     SELECT id, 'logs_deleted', ${actorPlaceholder}::uuid,
            logs || ' time log(s), ' || seconds || ' seconds, deleted with their task or project'
       FROM hit
     RETURNING id`,
    [...params, actorId]
  );
  return result.rows.length;
}
