import { PoolClient } from "pg";
import db from "../config/db";
import { IPassportSession } from "../interfaces/passport-session";
import { ServerResponse } from "../models/server-response";
import { DailyTimeEntry } from "../shared/daily-time-limit";
import { resolveTimeLogMoveDestinationAccess } from "../shared/task-work-log-access";
import { checkDailyTimeLimit } from "./daily-time-limit.service";
import { logTimeLogActivity } from "./activity-logs/activity-logs.service";
import { IActivityLogChangeType } from "./activity-logs/interfaces";
import { createWeekGuard, TimesheetLockedError } from "./timesheets/write-guard.service";

/**
 * Time-log writes (create, update/move, delete, the Time Entries page variants and the overnight split).
 *
 * One service for every caller: the task-work-log controller and the timesheet grid. Each function takes
 * the team explicitly and never reads or writes `users.active_team`. The request-level checks (who may
 * manage which log) stay with the caller; this layer owns the transaction, the row locks, the timesheet
 * week lock (S3), the daily limit and the activity log.
 *
 * Every function returns the HTTP status and response body, so the controller's responses stay identical.
 * Socket emits stay with the caller: `emitTaskIds` lists the tasks to notify, in order.
 */

export interface TimeLogContext {
  /** The caller, as the session sees them. */
  user: IPassportSession | undefined;
  /** The team the write belongs to. For the grid this is the task's team, not the session's. */
  teamId: string | undefined;
}

export interface TimeLogResult {
  status: number;
  body: ServerResponse<unknown>;
  emitTaskIds: string[];
}

export interface TimeLogEntryInput {
  id: string;
  seconds_spent: number;
  description?: string;
  formatted_start: string;
}

const result = (status: number, body: ServerResponse<unknown>, emitTaskIds: string[] = []): TimeLogResult => ({
  status,
  body,
  emitTaskIds,
});

/** A connection the caller owns (the timesheet grid runs many cells in one transaction), or null for "open your own". */
export type ExternalClient = PoolClient;

interface Tx {
  client: PoolClient;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

/**
 * Without `external` this is the original behaviour: own connection, BEGIN, COMMIT or ROLLBACK, release.
 * With `external` the caller owns the transaction: nothing here begins, commits, rolls back or releases,
 * so a failure is undone by the caller (a savepoint per cell).
 */
async function openTx(external?: ExternalClient): Promise<Tx> {
  if (external) {
    const noop = async () => undefined;
    return { client: external, begin: noop, commit: noop, rollback: noop, release: () => undefined };
  }
  const client = await db.connect();
  return {
    client,
    begin: async () => { await client.query("BEGIN"); },
    commit: async () => { await client.query("COMMIT"); },
    rollback: async () => { await client.query("ROLLBACK"); },
    release: () => client.release(),
  };
}

/** The 409 for a write into a Submitted (or locked Approved) week. Null for any other error. */
const lockedResult = (err: unknown): TimeLogResult | null =>
  err instanceof TimesheetLockedError
    ? result(409, new ServerResponse(false, err.toBody(), err.message))
    : null;

interface DailyLimitCheck {
  allowed: boolean;
  remainingSeconds?: number;
  exceededDay?: string;
}

const dailyLimitResult = (check: DailyLimitCheck): TimeLogResult => {
  const remainingHours = Math.floor((check.remainingSeconds || 0) / 3600);
  const remainingMins = Math.round(((check.remainingSeconds || 0) % 3600) / 60);
  const remainingStr = `${remainingHours}h ${remainingMins}m`;
  return result(
    400,
    new ServerResponse(
      false,
      {
        code: "DAILY_TIME_LIMIT_EXCEEDED",
        day: check.exceededDay,
        remaining_seconds: check.remainingSeconds,
        remaining_formatted: remainingStr,
      },
      `Daily time limit of 24 hours exceeded for ${check.exceededDay}. You have ${remainingStr} remaining.`
    )
  );
};

/**
 * SQL predicate (on a `task_work_log` row aliased `twl`) for "the caller may modify this log":
 * they logged it, or they're an owner/admin and the log belongs to a task in their own team.
 * `userParam`, `canEditOthersParam` and `teamParam` are the 1-based parameter positions of the
 * caller's user id, the (server-computed) owner/admin flag and their team id — every one is
 * referenced, so Postgres can always infer their types.
 */
export function timeLogModifiableByUser(userParam: number, canEditOthersParam: number, teamParam: number): string {
  return `(
    twl.user_id = $${userParam}
    OR ($${canEditOthersParam}::boolean AND EXISTS (
      SELECT 1
      FROM tasks t
      INNER JOIN projects p ON p.id = t.project_id
      WHERE t.id = twl.task_id AND p.team_id = $${teamParam}::uuid
    ))
  )`;
}

/** Creates one log per entry for the caller. */
export async function createTimeLogs(
  ctx: TimeLogContext,
  entries: TimeLogEntryInput[],
  external?: ExternalClient
): Promise<TimeLogResult> {
  const additions: DailyTimeEntry[] = entries.map(e => ({
    start: e.formatted_start,
    seconds: e.seconds_spent,
    isTimedSession: false,
  }));

  const tx = await openTx(external);
  const client = tx.client;
  try {
    await tx.begin();

    // Timesheet week lock: runs before the daily-limit check, and does nothing when approvals are off.
    const weekGuard = await createWeekGuard(client, ctx.teamId);
    await weekGuard.assertEditable(ctx.user?.id as string, entries.map(e => e.formatted_start));

    const check = await checkDailyTimeLimit(
      client,
      ctx.teamId as string,
      ctx.user?.id as string,
      additions,
      []
    );
    if (!check.allowed) {
      await tx.rollback();
      return dailyLimitResult(check);
    }

    const inserted = [];
    const affectedTaskIds = new Set<string>();

    for (const entry of entries) {
      const q = `INSERT INTO task_work_log (time_spent, description, task_id, user_id, created_at)
                   VALUES ($1, $2, $3, $4, $5)
                   RETURNING *;`;
      const params = [
        entry.seconds_spent,
        entry.description || null,
        entry.id,
        ctx.user?.id,
        entry.formatted_start,
      ];
      const res = await client.query(q, params);
      if (res.rows[0]) {
        inserted.push(res.rows[0]);
        affectedTaskIds.add(entry.id);
      }
    }

    for (const row of inserted) {
      await logTimeLogActivity({
        task_id: row.task_id,
        user_id: ctx.user?.id,
        team_id: ctx.teamId,
        log_type: IActivityLogChangeType.CREATE,
        old_value: null,
        new_value: row.time_spent,
        client,
      });
    }

    await tx.commit();

    return result(
      200,
      new ServerResponse(true, inserted.length === 1 ? inserted[0] : inserted),
      [...affectedTaskIds]
    );
  } catch (err) {
    await tx.rollback();
    const locked = lockedResult(err);
    if (locked) return locked;
    throw err;
  } finally {
    tx.release();
  }
}

export interface UpdateTimeLogInput {
  logId: string;
  seconds_spent: number;
  description?: string;
  formatted_start: string;
  new_task_id?: string;
  /** From the manage-access check: the log author (their daily limit applies) and a fallback team. */
  authorId: string;
  accessTeamId?: string | null;
}

/** Task drawer edit (PUT /task-time-log/:id), including moving the log to another task. */
export async function updateTimeLog(
  ctx: TimeLogContext,
  input: UpdateTimeLogInput,
  external?: ExternalClient
): Promise<TimeLogResult> {
  const { logId, seconds_spent, description, formatted_start, new_task_id } = input;

  const tx = await openTx(external);
  const client = tx.client;
  try {
    await tx.begin();

    // Lock the row first, then take oldTaskId from the locked snapshot so a
    // concurrent move cannot leave us authorizing/auditing against a stale task_id.
    const logRes = await client.query(
      `SELECT twl.task_id,
                twl.logged_by_timer,
                twl.time_spent,
                twl.created_at,
                p.team_id
         FROM task_work_log twl
         JOIN tasks t ON t.id = twl.task_id
         JOIN projects p ON p.id = t.project_id
         WHERE twl.id = $1::uuid
         FOR UPDATE;`,
      [logId]
    );
    const lockedLog = logRes.rows[0];
    if (!lockedLog) {
      await tx.rollback();
      return result(404, new ServerResponse(false, null, "Time log was not found."));
    }

    const oldTaskId: string = lockedLog.task_id;
    const wantsMove = Boolean(new_task_id && new_task_id !== oldTaskId);
    let targetTaskId = oldTaskId;
    const isTimer = Boolean(lockedLog.logged_by_timer);
    const previousTimeSpent = lockedLog.time_spent;
    const teamId = ctx.teamId || input.accessTeamId || lockedLog.team_id;

    // Destination authorization must run before the UPDATE (team boundary +
    // VIEW_PROJECT + canUserEditTask). Without this, new_task_id is an IDOR.
    // Pass the transaction client so auth helpers do not open a second pool
    // connection while this FOR UPDATE lock is held.
    if (wantsMove) {
      const moveAccess = await resolveTimeLogMoveDestinationAccess({
        destinationTaskId: new_task_id as string,
        sourceTeamId: teamId,
        user: ctx.user as NonNullable<typeof ctx.user>,
        client,
      });
      if (!moveAccess.ok) {
        await tx.rollback();
        return result(moveAccess.status, new ServerResponse(false, null, moveAccess.message));
      }
      targetTaskId = moveAccess.destination.task_id;
    }

    // Timesheet week lock on the old and the new date (a log moved between weeks touches both).
    const weekGuard = await createWeekGuard(client, teamId);
    await weekGuard.assertEditable(input.authorId, [lockedLog.created_at, formatted_start]);

    const additions: DailyTimeEntry[] = [
      {
        start: formatted_start,
        seconds: Number(seconds_spent),
        isTimedSession: isTimer,
      },
    ];

    const check = await checkDailyTimeLimit(
      client,
      teamId,
      input.authorId, // Member whose limit applies!
      additions,
      [logId]
    );
    if (!check.allowed) {
      await tx.rollback();
      return dailyLimitResult(check);
    }

    const q = `
        UPDATE task_work_log
        SET time_spent  = $2,
            description = $3,
            created_at  = $4,
            task_id = $5
        WHERE id = $1
        RETURNING task_id;
      `;
    const res = await client.query(q, [
      logId,
      seconds_spent,
      description || null,
      formatted_start,
      targetTaskId,
    ]);
    const [data] = res.rows;

    // Audit trail inside the same transaction as the move/update.
    // Store related task IDs only — never cross-project names. Activity log
    // readers resolve labels only when they have VIEW_PROJECT on that project.
    if (oldTaskId && data?.task_id && oldTaskId !== data.task_id) {
      await logTimeLogActivity({
        task_id: oldTaskId,
        user_id: ctx.user?.id,
        team_id: teamId,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: previousTimeSpent,
        new_value: data.task_id,
        next_string: "moved_to",
        client,
      });
      await logTimeLogActivity({
        task_id: data.task_id,
        user_id: ctx.user?.id,
        team_id: teamId,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: oldTaskId,
        new_value: seconds_spent,
        next_string: "moved_from",
        client,
      });
    } else if (data?.task_id) {
      await logTimeLogActivity({
        task_id: data.task_id,
        user_id: ctx.user?.id,
        team_id: teamId,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: previousTimeSpent,
        new_value: seconds_spent,
        client,
      });
    }

    await tx.commit();

    // Notify the new (or same) task, and the old one too when the log moved so its totals refresh.
    const emitTaskIds: string[] = [data?.task_id];
    if (oldTaskId && oldTaskId !== data?.task_id) emitTaskIds.push(oldTaskId);

    return result(200, new ServerResponse(true, data), emitTaskIds);
  } catch (err) {
    await tx.rollback();
    const locked = lockedResult(err);
    if (locked) return locked;
    throw err;
  } finally {
    tx.release();
  }
}

export interface DeleteTimeLogInput {
  logId: string;
}

/** deleteTimeLog on a connection the caller owns: lock the log, check its week, delete, audit, all in the caller's transaction. */
async function deleteTimeLogIn(client: PoolClient, ctx: TimeLogContext, input: DeleteTimeLogInput): Promise<TimeLogResult> {
  try {
    const weekGuard = await createWeekGuard(client, ctx.teamId);
    const logRes = await client.query(
      `SELECT created_at, user_id FROM task_work_log WHERE id = $1 FOR UPDATE;`,
      [input.logId]
    );
    if (weekGuard.active && logRes.rows[0]) {
      await weekGuard.assertEditable(logRes.rows[0].user_id, [logRes.rows[0].created_at], client);
    }
    const res = await client.query(
      `DELETE FROM task_work_log WHERE id = $1 RETURNING task_id, time_spent;`,
      [input.logId]
    );
    const [data] = res.rows;
    if (data?.task_id) {
      await logTimeLogActivity({
        task_id: data.task_id,
        user_id: ctx.user?.id,
        team_id: ctx.teamId,
        log_type: IActivityLogChangeType.DELETE,
        old_value: data.time_spent,
        new_value: null,
        client,
      });
    }
    return result(200, new ServerResponse(true, data), [data?.task_id]);
  } catch (err) {
    const locked = lockedResult(err);
    if (locked) return locked;
    throw err;
  }
}

/** Task drawer delete (DELETE /task-time-log/:id). The caller has already checked manage access. */
export async function deleteTimeLog(
  ctx: TimeLogContext,
  input: DeleteTimeLogInput,
  external?: ExternalClient
): Promise<TimeLogResult> {
  if (external) return deleteTimeLogIn(external, ctx, input);
  const q = `DELETE
               FROM task_work_log
               WHERE id = $1
               RETURNING task_id, time_spent;`;
  let res;
  const weekGuard = await createWeekGuard(db, ctx.teamId);
  if (weekGuard.active) {
    // Approvals are on: read the log's date and author, check the week, then delete, in one transaction.
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const logRes = await client.query(
        `SELECT created_at, user_id FROM task_work_log WHERE id = $1 FOR UPDATE;`,
        [input.logId]
      );
      if (logRes.rows[0]) {
        await weekGuard.assertEditable(logRes.rows[0].user_id, [logRes.rows[0].created_at], client);
      }
      res = await client.query(q, [input.logId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      const locked = lockedResult(err);
      if (locked) return locked;
      throw err;
    } finally {
      client.release();
    }
  } else {
    res = await db.query(q, [input.logId]);
  }
  const [data] = res.rows;

  if (data?.task_id) {
    await logTimeLogActivity({
      task_id: data.task_id,
      user_id: ctx.user?.id,
      team_id: ctx.teamId,
      log_type: IActivityLogChangeType.DELETE,
      old_value: data.time_spent,
      new_value: null,
    });
  }

  return result(200, new ServerResponse(true, data), [data?.task_id]);
}

export interface UpdateTimeEntryInput {
  logId: string;
  seconds_spent: number;
  description?: string;
  formatted_start: string;
  /** Owner or admin: may edit logs of other members of the team. */
  canEditOthers: boolean;
}

/** Time Entries page edit (PUT /task-time-log/entries/:id). No move to another task. */
export async function updateTimeEntry(
  ctx: TimeLogContext,
  input: UpdateTimeEntryInput
): Promise<TimeLogResult> {
  const { logId, seconds_spent, description, formatted_start, canEditOthers } = input;

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const lockQ = `
        SELECT twl.task_id, twl.user_id, twl.logged_by_timer, twl.time_spent, twl.created_at, p.team_id
        FROM task_work_log AS twl
        INNER JOIN tasks t ON t.id = twl.task_id
        INNER JOIN projects p ON p.id = t.project_id
        WHERE twl.id = $1
          AND ${timeLogModifiableByUser(2, 3, 4)}
        FOR UPDATE;
      `;
    const lockRes = await client.query(lockQ, [logId, ctx.user?.id, canEditOthers, ctx.teamId]);
    const originalLog = lockRes.rows[0];
    if (!originalLog) {
      await client.query("ROLLBACK");
      return result(403, new ServerResponse(false, null, "You can only edit your own time entries."));
    }

    // Timesheet week lock on the old and the new date, for the log's author.
    const teamId = ctx.teamId || originalLog.team_id;
    const weekGuard = await createWeekGuard(client, teamId);
    await weekGuard.assertEditable(originalLog.user_id, [originalLog.created_at, formatted_start]);

    const additions: DailyTimeEntry[] = [
      {
        start: formatted_start,
        seconds: Number(seconds_spent),
        isTimedSession: Boolean(originalLog.logged_by_timer),
      },
    ];

    const check = await checkDailyTimeLimit(
      client,
      teamId,
      originalLog.user_id, // Member whose limit applies!
      additions,
      [logId]
    );
    if (!check.allowed) {
      await client.query("ROLLBACK");
      return dailyLimitResult(check);
    }

    const q = `
        UPDATE task_work_log AS twl
        SET time_spent  = $2,
            description = $3,
            created_at  = $4
        WHERE twl.id = $1
        RETURNING twl.task_id;
      `;
    const res = await client.query(q, [logId, seconds_spent, description || null, formatted_start]);
    const [data] = res.rows;

    if (data?.task_id) {
      await logTimeLogActivity({
        task_id: data.task_id,
        user_id: ctx.user?.id,
        team_id: ctx.teamId,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: originalLog.time_spent,
        new_value: seconds_spent,
        client,
      });
    }

    await client.query("COMMIT");

    return result(200, new ServerResponse(true, data), [data?.task_id]);
  } catch (err) {
    await client.query("ROLLBACK");
    const locked = lockedResult(err);
    if (locked) return locked;
    throw err;
  } finally {
    client.release();
  }
}

export interface DeleteTimeEntryInput {
  logId: string;
  /** The task the log must belong to. */
  taskId: string | undefined;
  canEditOthers: boolean;
}

/** Time Entries page delete (DELETE /task-time-log/entries/:id). */
export async function deleteTimeEntry(
  ctx: TimeLogContext,
  input: DeleteTimeEntryInput
): Promise<TimeLogResult> {
  const q = `DELETE
               FROM task_work_log AS twl
               WHERE twl.id = $1
                 AND twl.task_id = $2
                 AND ${timeLogModifiableByUser(3, 4, 5)}
               RETURNING twl.task_id, twl.time_spent;`;
  const params = [input.logId, input.taskId, ctx.user?.id, input.canEditOthers, ctx.teamId];
  let res;
  const weekGuard = await createWeekGuard(db, ctx.teamId);
  if (weekGuard.active) {
    // Approvals are on: lock the log the caller may delete, check its week, then delete it.
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const logRes = await client.query(
        `SELECT twl.created_at, twl.user_id
             FROM task_work_log AS twl
            WHERE twl.id = $1
              AND twl.task_id = $2
              AND ${timeLogModifiableByUser(3, 4, 5)}
            FOR UPDATE;`,
        params
      );
      if (logRes.rows[0]) {
        await weekGuard.assertEditable(logRes.rows[0].user_id, [logRes.rows[0].created_at], client);
      }
      res = await client.query(q, params);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      const locked = lockedResult(err);
      if (locked) return locked;
      throw err;
    } finally {
      client.release();
    }
  } else {
    res = await db.query(q, params);
  }
  const [data] = res.rows;

  if (!data) {
    return result(403, new ServerResponse(false, null, "You can only delete your own time entries."));
  }

  await logTimeLogActivity({
    task_id: data.task_id,
    user_id: ctx.user?.id,
    team_id: ctx.teamId,
    log_type: IActivityLogChangeType.DELETE,
    old_value: data.time_spent,
    new_value: null,
  });

  return result(200, new ServerResponse(true, data), [data.task_id]);
}

export interface SplitTimeEntryInput {
  logId: string;
  segment1: { seconds_spent: number; formatted_start: string; description?: string };
  segment2: { seconds_spent: number; formatted_start: string };
  canEditOthers: boolean;
}

/**
 * Time Entries page overnight split (POST /task-time-log/entries/:id/split): updates the existing log
 * (day 1) and inserts the day-2 log for the ORIGINAL user and task, in one transaction.
 */
export async function splitTimeEntry(
  ctx: TimeLogContext,
  input: SplitTimeEntryInput
): Promise<TimeLogResult> {
  const { segment1, segment2 } = input;
  let taskId: string | undefined;

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const lockResult = await client.query(
      `SELECT twl.task_id, twl.user_id, twl.created_at
         FROM task_work_log AS twl
         WHERE twl.id = $1
           AND ${timeLogModifiableByUser(2, 3, 4)}
         FOR UPDATE`,
      [input.logId, ctx.user?.id, input.canEditOthers, ctx.teamId]
    );
    const originalLog = lockResult.rows[0];
    if (!originalLog) {
      await client.query("ROLLBACK");
      return result(403, new ServerResponse(false, null, "You can only edit your own time entries."));
    }
    const { task_id: originalTaskId, user_id: originalUserId } = originalLog;
    taskId = originalTaskId;

    // Timesheet week lock on the original date and both new segment dates.
    const weekGuard = await createWeekGuard(client, ctx.teamId);
    await weekGuard.assertEditable(originalUserId, [
      originalLog.created_at,
      segment1.formatted_start,
      segment2.formatted_start,
    ]);

    const additions: DailyTimeEntry[] = [
      {
        start: segment1.formatted_start,
        seconds: Number(segment1.seconds_spent),
        isTimedSession: false,
      },
      {
        start: segment2.formatted_start,
        seconds: Number(segment2.seconds_spent),
        isTimedSession: false,
      },
    ];

    const check = await checkDailyTimeLimit(
      client,
      ctx.teamId as string,
      originalUserId,
      additions,
      [input.logId]
    );
    if (!check.allowed) {
      await client.query("ROLLBACK");
      return dailyLimitResult(check);
    }

    // Update segment 1 (the existing row).
    await client.query(
      `UPDATE task_work_log
         SET time_spent  = $2,
             description = $3,
             created_at  = $4
         WHERE id = $1;`,
      [input.logId, segment1.seconds_spent, segment1.description ?? null, segment1.formatted_start]
    );

    // Insert segment 2 with the ORIGINAL user_id so ownership is preserved.
    await client.query(
      `INSERT INTO task_work_log (time_spent, description, task_id, user_id, created_at)
         VALUES ($1, $2, $3, $4, $5);`,
      [
        segment2.seconds_spent,
        segment1.description ?? null, // carry the same description as segment 1
        originalTaskId,
        originalUserId, // preserve original member's id
        segment2.formatted_start,
      ]
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    const locked = lockedResult(err);
    if (locked) return locked;
    throw err;
  } finally {
    client.release();
  }

  return result(200, new ServerResponse(true, null), taskId ? [taskId] : []);
}
