import moment from "moment-timezone";
import { PoolClient } from "pg";
import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { isValidUuid } from "../../shared/validation-helpers";
import { checkTimeLogAccess, checkTimeLogDates } from "../task-work-log-checks.service";
import { createTimeLogs, deleteTimeLog, TimeLogResult, updateTimeLog } from "../task-work-log.service";
import { getNoTimesheetReason } from "./capabilities.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { resolveMemberTimezone } from "./week.service";

/**
 * POST, PATCH and DELETE /my/entries: one time entry of the caller's own, for the timesheet drawer.
 *
 * Built on the S3a time-log service, so each write gets the task access check, the project-date and
 * backdate rules, the daily limit and the S3 week lock. The team comes from the task, never from the
 * session, and users.active_team is never read or written. Time logging, so no Business gate.
 *
 * `start` and `end` without a UTC offset are wall-clock time in the member's timezone, the zone the
 * grid buckets days in. A range that crosses local midnight is stored as two entries, one per day, as
 * the other time-log forms do, so a move into another week is checked against both weeks.
 */

const MAX_SECONDS = 86400;

export interface EntryInput {
  taskId?: unknown;
  start?: unknown;
  end?: unknown;
  seconds?: unknown;
  description?: unknown;
}

export interface EntryOutcome {
  /** The entry, and the second one when the range crossed midnight. */
  ids: string[];
  /** Tasks (and their team) whose time changed, for the socket notification after commit. */
  changed: Array<{ teamId: string; taskId: string }>;
}

interface Segment {
  start: string;
  seconds: number;
}

interface TaskAccess {
  teamId: string;
  user: IPassportSession;
}

const invalid = (code: string, message: string) => new TimesheetApiError(422, code, message);

async function assertEnabled(user: IPassportSession): Promise<void> {
  const reason = await getNoTimesheetReason(user.id as string, user.organization_id as string);
  if (reason) throw timesheetsNotEnabled(reason);
}

/** Access to the task, in a team of the caller's organization. */
async function taskAccess(user: IPassportSession, taskId: string): Promise<TaskAccess> {
  const access = await checkTimeLogAccess(user, taskId);
  if (!access.allowed) throw new TimesheetApiError(access.status, access.code ?? "FORBIDDEN", access.message);
  const team = await db.query("SELECT organization_id FROM teams WHERE id = $1", [access.teamId]);
  if (team.rows[0]?.organization_id !== user.organization_id) {
    throw new TimesheetApiError(403, "TASK_NOT_IN_ORGANIZATION", "You do not have permission to access this task");
  }
  return { teamId: access.teamId, user: access.user };
}

async function assertDates(access: TaskAccess, taskId: string, workLogId: string | null, start: string): Promise<void> {
  const problem = await checkTimeLogDates({ taskId, workLogId, formattedStart: start, userId: access.user.id, teamId: access.teamId });
  if (problem) throw new TimesheetApiError(400, "DATE_NOT_ALLOWED", problem);
}

/** A saved week keeps the zone it was created with; otherwise the member's current one (as GET /my does). */
async function timezoneAt(user: IPassportSession, instant: Date): Promise<string> {
  const saved = await db.query(
    `SELECT timezone FROM timesheets
      WHERE user_id = $1 AND organization_id = $2 AND period_start <= $3 AND period_end > $3 LIMIT 1`,
    [user.id, user.organization_id, instant]
  );
  if (saved.rows[0]) return saved.rows[0].timezone as string;
  return (await resolveMemberTimezone(db, user.id as string, process.env)).timezone;
}

const LOCAL_OR_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

function parseInstant(value: unknown, timezone: string, field: string): moment.Moment {
  if (typeof value !== "string" || !LOCAL_OR_ISO.test(value)) {
    throw invalid("INVALID_DATE", `${field} must be a date and time, for example 2026-12-14T09:00.`);
  }
  const parsed = moment.tz(value, timezone);
  if (!parsed.isValid()) throw invalid("INVALID_DATE", `${field} is not a real date and time.`);
  return parsed;
}

/** The length in seconds from `end` or `seconds`; null when neither is given. */
function parseDuration(input: EntryInput, start: moment.Moment, timezone: string): number | null {
  const hasEnd = input.end !== undefined;
  const hasSeconds = input.seconds !== undefined;
  if (hasEnd && hasSeconds) throw invalid("INVALID_DURATION", "Send either end or seconds, not both.");
  if (!hasEnd && !hasSeconds) return null;
  const seconds = hasEnd ? parseInstant(input.end, timezone, "end").diff(start, "seconds") : input.seconds;
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds <= 0) {
    throw invalid("INVALID_DURATION", "Duration must be greater than 0.");
  }
  if (seconds > MAX_SECONDS) throw invalid("INVALID_DURATION", "An entry cannot be longer than 24 hours.");
  return seconds;
}

/** One segment, or two when the range crosses local midnight. */
function splitAtMidnight(start: moment.Moment, seconds: number): Segment[] {
  const midnight = start.clone().add(1, "day").startOf("day");
  const first = midnight.diff(start, "seconds");
  if (seconds <= first) return [{ start: start.toISOString(), seconds }];
  return [
    { start: start.toISOString(), seconds: first },
    { start: midnight.toISOString(), seconds: seconds - first },
  ];
}

function parseDescription(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalid("INVALID_DESCRIPTION", "description must be text.");
  return value;
}

/** A refusal from the time-log service keeps its status, code, details and message. */
function ensureSaved(outcome: TimeLogResult): void {
  if (outcome.status === 200) return;
  const { code, ...details } = (outcome.body.body ?? {}) as { code?: string } & Record<string, unknown>;
  throw new TimesheetApiError(outcome.status, code ?? "REFUSED", outcome.body.message || "The time could not be saved.", details);
}

const insertedIds = (outcome: TimeLogResult): string[] =>
  ([] as Array<{ id: string }>).concat(outcome.body.body as { id: string }).map(row => row.id);

async function inTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const done = await run(client);
    await client.query("COMMIT");
    return done;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function createEntry(user: IPassportSession, input: EntryInput): Promise<EntryOutcome> {
  await assertEnabled(user);
  if (typeof input.taskId !== "string" || !isValidUuid(input.taskId)) throw invalid("INVALID_TASK", "taskId must be a task id.");
  const taskId = input.taskId;
  const access = await taskAccess(user, taskId);
  const description = parseDescription(input.description);

  const guess = moment.utc(typeof input.start === "string" && LOCAL_OR_ISO.test(input.start) ? input.start : undefined);
  const timezone = await timezoneAt(user, guess.toDate());
  const start = parseInstant(input.start, timezone, "start");
  const seconds = parseDuration(input, start, timezone);
  if (seconds === null) throw invalid("INVALID_DURATION", "An end or a duration is required.");

  const segments = splitAtMidnight(start, seconds);
  for (const segment of segments) await assertDates(access, taskId, null, segment.start);

  const ids = await inTransaction(async client => {
    const outcome = await createTimeLogs(
      { user: access.user, teamId: access.teamId },
      segments.map(s => ({ id: taskId, seconds_spent: s.seconds, formatted_start: s.start, description })),
      client
    );
    ensureSaved(outcome);
    return insertedIds(outcome);
  });
  return { ids, changed: [{ teamId: access.teamId, taskId }] };
}

interface OwnEntry {
  id: string;
  taskId: string;
  seconds: number;
  createdAt: Date;
  description: string | null;
}

/** 404 for an unknown id, 403 for another person's entry. `FOR UPDATE` when a client's transaction is open. */
async function ownEntry(user: IPassportSession, logId: string, client?: PoolClient): Promise<OwnEntry> {
  const missing = new TimesheetApiError(404, "ENTRY_NOT_FOUND", "Time entry not found.");
  if (!isValidUuid(logId)) throw missing;
  const found = await (client ?? db).query(
    `SELECT id, task_id, user_id, time_spent, created_at, description FROM task_work_log WHERE id = $1${client ? " FOR UPDATE" : ""}`,
    [logId]
  );
  const row = found.rows[0];
  if (!row) throw missing;
  if (row.user_id !== user.id) throw new TimesheetApiError(403, "NOT_YOUR_ENTRY", "You can only change your own time entries.");
  return {
    id: row.id,
    taskId: row.task_id,
    seconds: Number(row.time_spent),
    createdAt: new Date(row.created_at),
    description: row.description ?? null,
  };
}

/** Fields left out keep their value. A new start without an end or duration moves the entry. */
export async function updateEntry(user: IPassportSession, logId: string, input: EntryInput): Promise<EntryOutcome> {
  await assertEnabled(user);
  const current = await ownEntry(user, logId);
  const sourceAccess = await taskAccess(user, current.taskId);

  if (input.taskId !== undefined && (typeof input.taskId !== "string" || !isValidUuid(input.taskId))) {
    throw invalid("INVALID_TASK", "taskId must be a task id.");
  }
  const taskId = (input.taskId as string | undefined) ?? current.taskId;
  const targetAccess = taskId === current.taskId ? sourceAccess : await taskAccess(user, taskId);

  const timezone = await timezoneAt(user, current.createdAt);
  const start = input.start === undefined ? moment.tz(current.createdAt, timezone) : parseInstant(input.start, timezone, "start");
  const duration = parseDuration(input, start, timezone);
  const timeChanged = input.start !== undefined || duration !== null;
  // Only a changed time is split: editing the description of an old overnight entry leaves it whole.
  const segments = timeChanged
    ? splitAtMidnight(start, duration ?? current.seconds)
    : [{ start: current.createdAt.toISOString(), seconds: current.seconds }];
  const description = input.description === undefined ? (current.description ?? undefined) : parseDescription(input.description);

  for (const [index, segment] of segments.entries()) {
    await assertDates(targetAccess, taskId, index === 0 ? logId : null, segment.start);
  }

  const ids = await inTransaction(async client => {
    await ownEntry(user, logId, client);
    const [first, second] = segments;
    ensureSaved(
      await updateTimeLog(
        { user: sourceAccess.user, teamId: sourceAccess.teamId },
        {
          logId,
          seconds_spent: first.seconds,
          formatted_start: first.start,
          description,
          new_task_id: taskId,
          authorId: user.id as string,
          accessTeamId: sourceAccess.teamId,
        },
        client
      )
    );
    if (!second) return [logId];
    const created = await createTimeLogs(
      { user: targetAccess.user, teamId: targetAccess.teamId },
      [{ id: taskId, seconds_spent: second.seconds, formatted_start: second.start, description }],
      client
    );
    ensureSaved(created);
    return [logId, ...insertedIds(created)];
  });

  const changed = [{ teamId: targetAccess.teamId, taskId }];
  if (taskId !== current.taskId) changed.push({ teamId: sourceAccess.teamId, taskId: current.taskId });
  return { ids, changed };
}

/** The daily limit has nothing to check on a delete: it can only lower a day's total. */
export async function deleteEntry(user: IPassportSession, logId: string): Promise<EntryOutcome> {
  await assertEnabled(user);
  const current = await ownEntry(user, logId);
  const access = await taskAccess(user, current.taskId);
  await assertDates(access, current.taskId, logId, current.createdAt.toISOString());

  await inTransaction(async client => {
    await ownEntry(user, logId, client);
    ensureSaved(await deleteTimeLog({ user: access.user, teamId: access.teamId }, { logId }, client));
  });
  return { ids: [logId], changed: [{ teamId: access.teamId, taskId: current.taskId }] };
}
