import moment from "moment-timezone";
import { PoolClient } from "pg";
import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { addDays } from "../../shared/task-hours";
import { computeWeekBounds } from "../../shared/timesheet-week";
import { isValidUuid } from "../../shared/validation-helpers";
import { checkTimeLogAccess, checkTimeLogDates } from "../task-work-log-checks.service";
import { createTimeLogs, deleteTimeLog, TimeLogResult, updateTimeLog } from "../task-work-log.service";
import { getNoTimesheetReason } from "./capabilities.service";
import { resolveRequestedWeek } from "./my-week.service";
import { getTimesheetSettings } from "./timesheet-settings.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";

/**
 * PUT /my/:week/cells. One call per cell into the S3a time-log service, so every cell gets the same
 * checks as the task drawer (access, project dates, backdate, daily limit) plus the S3 week lock.
 *
 * Cell save rules, per task and day:
 * - empty day, value entered: create one log for that day;
 * - one log: update it to the value;
 * - several logs: change the newest by the difference; if the newest would end at 0 or less, refuse with
 *   422 CELL_HAS_MULTIPLE_ENTRIES;
 * - cleared (0): delete all of that task's logs on that day.
 *
 * The team comes from each task, never from the session, and users.active_team is never read or written.
 * All cells run in one transaction; each cell has its own savepoint, so one refused cell does not undo
 * the others, and a failed cell leaves nothing behind.
 */

export const MAX_CELLS_PER_REQUEST = 200;
const SECONDS_PER_DAY = 86400;

export interface CellInput {
  taskId: string;
  date: string;
  seconds: number;
}

export type CellAction = "created" | "updated" | "deleted" | "unchanged";

export interface CellResult {
  taskId: string;
  date: string;
  ok: boolean;
  /** HTTP-style status for this cell: 200 saved, otherwise the reason it was refused. */
  status: number;
  action?: CellAction;
  /** The day's total for this task after the save. */
  seconds?: number;
  code?: string;
  message?: string;
}

export interface SaveCellsOutcome {
  weekStart: string;
  results: CellResult[];
  /** Tasks (and their team) whose time changed, for the socket notification after commit. */
  changed: Array<{ teamId: string; taskId: string }>;
}

/** A refusal for one cell. Thrown inside the cell's savepoint, so nothing the cell did is kept. */
class CellRefused extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function parseCells(raw: unknown): Array<{ taskId: unknown; date: unknown; seconds: unknown }> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TimesheetApiError(400, "INVALID_CELLS", "cells must be a non-empty list.");
  }
  if (raw.length > MAX_CELLS_PER_REQUEST) {
    throw new TimesheetApiError(400, "TOO_MANY_CELLS", `At most ${MAX_CELLS_PER_REQUEST} cells can be saved at once.`);
  }
  return raw.map(cell => {
    const value = (cell ?? {}) as Record<string, unknown>;
    return { taskId: value.taskId, date: value.date, seconds: value.seconds };
  });
}

/** 422 INVALID_DURATION: not a whole number of minutes, negative, or over a day. */
export function durationProblem(seconds: unknown): string | null {
  if (typeof seconds !== "number" || !Number.isInteger(seconds)) return "seconds must be a whole number.";
  if (seconds < 0) return "seconds cannot be negative.";
  if (seconds > SECONDS_PER_DAY) return "seconds cannot be more than 86400 (24 hours).";
  if (seconds % 60 !== 0) return "time must be a whole number of minutes.";
  return null;
}

const failure = (cell: { taskId: unknown; date: unknown }, status: number, code: string, message: string): CellResult => ({
  taskId: String(cell.taskId),
  date: String(cell.date),
  ok: false,
  status,
  code,
  message,
});

function toRefusal(outcome: TimeLogResult): CellRefused {
  const body = outcome.body.body as { code?: string } | null;
  return new CellRefused(outcome.status, body?.code ?? "REFUSED", outcome.body.message || "The time could not be saved.");
}

const EXISTING_SQL = `
  SELECT id, time_spent, created_at
    FROM task_work_log
   WHERE user_id = $1 AND task_id = $2 AND created_at >= $3 AND created_at < $4
   ORDER BY created_at DESC, id DESC
   FOR UPDATE`;

async function saveOneCell(
  client: PoolClient,
  user: IPassportSession,
  orgId: string,
  cell: CellInput,
  timezone: string
): Promise<{ result: CellResult; changed?: { teamId: string; taskId: string } }> {
  const userId = user.id as string;

  const access = await checkTimeLogAccess(user, cell.taskId);
  if (!access.allowed) throw new CellRefused(access.status, access.code ?? "FORBIDDEN", access.message);

  // The timesheet is per organization: a task of another organization is not part of this week.
  const team = await client.query("SELECT organization_id FROM teams WHERE id = $1", [access.teamId]);
  if (team.rows[0]?.organization_id !== orgId) {
    throw new CellRefused(403, "TASK_NOT_IN_ORGANIZATION", "You do not have permission to access this task");
  }

  const ctx = { user: access.user, teamId: access.teamId };
  const dayStart = moment.tz(cell.date, "YYYY-MM-DD", timezone).startOf("day");
  const dayEnd = moment.tz(addDays(cell.date, 1), "YYYY-MM-DD", timezone).startOf("day");
  // New logs sit at local noon, which is inside the day whatever the daylight saving shift.
  const noon = moment.tz(`${cell.date} 12:00`, "YYYY-MM-DD HH:mm", timezone).toISOString();

  const existing = (await client.query(EXISTING_SQL, [userId, cell.taskId, dayStart.toDate(), dayEnd.toDate()])).rows.map(row => ({
    id: row.id as string,
    seconds: Number(row.time_spent),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  }));
  const current = existing.reduce((sum, row) => sum + row.seconds, 0);
  const changed = { teamId: access.teamId, taskId: cell.taskId };
  const saved = (action: CellAction, seconds: number) => ({
    result: { taskId: cell.taskId, date: cell.date, ok: true, status: 200, action, seconds } as CellResult,
    changed: action === "unchanged" ? undefined : changed,
  });

  if (cell.seconds === current) return saved("unchanged", current);

  // Cleared: delete every log of the task on that day.
  if (cell.seconds === 0) {
    for (const row of existing) {
      const outcome = await deleteTimeLog(ctx, { logId: row.id }, client);
      if (outcome.status !== 200) throw toRefusal(outcome);
    }
    return saved("deleted", 0);
  }

  // Date rules apply to a value that creates or changes time (the same two checks the validators run).
  const dateProblem = await checkTimeLogDates({
    taskId: cell.taskId,
    workLogId: existing[0]?.id ?? null,
    formattedStart: existing[0]?.createdAt ?? noon,
    userId,
    teamId: access.teamId,
  });
  if (dateProblem) throw new CellRefused(400, "DATE_NOT_ALLOWED", dateProblem);

  if (existing.length === 0) {
    const outcome = await createTimeLogs(ctx, [{ id: cell.taskId, seconds_spent: cell.seconds, formatted_start: noon }], client);
    if (outcome.status !== 200) throw toRefusal(outcome);
    return saved("created", cell.seconds);
  }

  // One log, or the newest of several: it takes the difference.
  const newest = existing[0];
  const target = newest.seconds + (cell.seconds - current);
  if (target <= 0) {
    throw new CellRefused(422, "CELL_HAS_MULTIPLE_ENTRIES", "This day has several entries. Edit them individually.");
  }
  const outcome = await updateTimeLog(
    ctx,
    { logId: newest.id, seconds_spent: target, formatted_start: newest.createdAt, authorId: userId, accessTeamId: access.teamId },
    client
  );
  if (outcome.status !== 200) throw toRefusal(outcome);
  return saved("updated", cell.seconds);
}

export async function saveCells(user: IPassportSession, weekParam: string | undefined, rawCells: unknown): Promise<SaveCellsOutcome> {
  const userId = user.id as string;
  const orgId = user.organization_id as string;
  const cells = parseCells(rawCells);

  const reason = await getNoTimesheetReason(userId, orgId);
  if (reason) throw timesheetsNotEnabled(reason);
  const resolved = await resolveRequestedWeek({ userId, orgId }, weekParam, db, new Date(), { allowSubmitted: true });

  // lock_approved off leaves approved weeks editable, but not ones older than the window.
  if (resolved.beforeWindow && !(await getTimesheetSettings(orgId)).lockApproved) {
    const row = await db.query(
      "SELECT 1 FROM timesheets WHERE user_id = $1 AND organization_id = $2 AND week_start = $3::date AND status = 'approved'",
      [userId, orgId, resolved.weekStart]
    );
    if (row.rows.length > 0) {
      throw new TimesheetApiError(400, "WEEK_OUT_OF_RANGE", "This approved week is too old to edit.");
    }
  }

  const client = await db.connect();
  const results: CellResult[] = [];
  const changed = new Map<string, { teamId: string; taskId: string }>();
  try {
    await client.query("BEGIN");

    // A saved week keeps the zone it was created with; otherwise the member's current one.
    const saved = await client.query(
      "SELECT timezone FROM timesheets WHERE user_id = $1 AND organization_id = $2 AND week_start = $3::date",
      [userId, orgId, resolved.weekStart]
    );
    const timezone = (saved.rows[0]?.timezone as string | undefined) ?? resolved.timezone;
    const days = new Set(computeWeekBounds(resolved.weekStart, timezone).days);

    for (let index = 0; index < cells.length; index++) {
      const raw = cells[index];
      if (typeof raw.taskId !== "string" || !isValidUuid(raw.taskId)) {
        results.push(failure(raw, 400, "INVALID_TASK", "taskId must be a task id."));
        continue;
      }
      if (typeof raw.date !== "string" || !DAY_PATTERN.test(raw.date) || !moment(raw.date, "YYYY-MM-DD", true).isValid()) {
        results.push(failure(raw, 400, "INVALID_DATE", "date must be YYYY-MM-DD."));
        continue;
      }
      if (!days.has(raw.date)) {
        results.push(failure(raw, 422, "DATE_NOT_IN_WEEK", "That day is not in this week."));
        continue;
      }
      const problem = durationProblem(raw.seconds);
      if (problem) {
        results.push(failure(raw, 422, "INVALID_DURATION", problem));
        continue;
      }

      const cell: CellInput = { taskId: raw.taskId, date: raw.date, seconds: raw.seconds as number };
      const savepoint = `cell_${index}`;
      await client.query(`SAVEPOINT ${savepoint}`);
      try {
        const done = await saveOneCell(client, user, orgId, cell, timezone);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        results.push(done.result);
        if (done.changed) changed.set(`${done.changed.teamId}:${done.changed.taskId}`, done.changed);
      } catch (err) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        if (err instanceof CellRefused) {
          results.push(failure(cell, err.status, err.code, err.message));
        } else {
          throw err;
        }
      }
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return { weekStart: resolved.weekStart, results, changed: Array.from(changed.values()) };
}
