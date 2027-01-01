import type { PoolClient } from "pg";
import db from "../config/db";
import { IO } from "../shared/io";
import { log_error } from "../shared/utils";
import { SocketEvents } from "../socket.io/events";
import { checkDailyTimeLimit } from "./daily-time-limit.service";
import { logTimeLogActivity } from "./activity-logs/activity-logs.service";
import { IActivityLogChangeType } from "./activity-logs/interfaces";

const MAX_TIME_LOG_DESCRIPTION_LENGTH = 500;

export type TimeLogMutationResult =
  | { ok: true; id: string }
  | { ok: false; reason: "daily_limit" };

export interface CreateTimeLogInput {
  teamId: string;
  taskId: string;
  userId: string;
  timeSpentSeconds: number;
  description?: string | null;
  startedAt: Date | string;
}

export interface UpdateTimeLogInput {
  teamId: string;
  id: string;
  timeSpentSeconds: number;
  description?: string | null;
  startedAt: Date | string;
}

export interface DeleteTimeLogInput {
  teamId: string;
  id: string;
}

function validateTimeSpentSeconds(timeSpentSeconds: number): number {
  if (typeof timeSpentSeconds !== "number" || !Number.isFinite(timeSpentSeconds) || timeSpentSeconds < 0) {
    throw new Error("timeSpentSeconds must be a non-negative finite number");
  }
  return timeSpentSeconds;
}

function normalizeDescription(description: string | null | undefined): string | null {
  if (description === undefined || description === null || description === "") {
    return null;
  }
  const text = String(description);
  if ([...text].length > MAX_TIME_LOG_DESCRIPTION_LENGTH) {
    throw new Error(`Time log description must be at most ${MAX_TIME_LOG_DESCRIPTION_LENGTH} characters`);
  }
  return text;
}

function normalizeStartedAt(startedAt: Date | string): string {
  const parsed = startedAt instanceof Date ? startedAt : new Date(startedAt);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid startedAt timestamp");
  }
  return parsed.toISOString();
}

/**
 * Creates a manual time log entry inside the caller's transaction.
 * Never begins, commits, rolls back, or releases `client`.
 */
export async function createTimeLog(
  client: PoolClient,
  input: CreateTimeLogInput
): Promise<TimeLogMutationResult> {
  const { teamId, taskId, userId, timeSpentSeconds, description, startedAt } = input;
  if (!teamId || !taskId || !userId) {
    throw new Error("teamId, taskId and userId are required");
  }

  const seconds = validateTimeSpentSeconds(timeSpentSeconds);
  const normalizedDescription = normalizeDescription(description);
  const startIso = normalizeStartedAt(startedAt);

  const taskResult = await client.query(
    `SELECT t.id
       FROM tasks t
       INNER JOIN projects p ON p.id = t.project_id
      WHERE t.id = $1 AND p.team_id = $2
      LIMIT 1`,
    [taskId, teamId]
  );
  if (taskResult.rows.length === 0) {
    throw new Error("Task not found");
  }

  const memberResult = await client.query(
    `SELECT 1
       FROM team_members tm
      WHERE tm.team_id = $1 AND tm.user_id = $2 AND tm.active IS TRUE
      LIMIT 1`,
    [teamId, userId]
  );
  if (memberResult.rows.length === 0) {
    throw new Error("User is not an active member of this team");
  }

  const limitCheck = await checkDailyTimeLimit(
    client,
    teamId,
    userId,
    [{ start: startIso, seconds, isTimedSession: false }],
    []
  );
  if (!limitCheck.allowed) {
    return { ok: false, reason: "daily_limit" };
  }

  const insertResult = await client.query<{ id: string }>(
    `INSERT INTO task_work_log (time_spent, description, task_id, user_id, created_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [seconds, normalizedDescription, taskId, userId, startIso]
  );
  const id = insertResult.rows[0]?.id;
  if (!id) {
    throw new Error("Failed to create time log");
  }

  await logTimeLogActivity({
    task_id: taskId,
    user_id: userId,
    team_id: teamId,
    log_type: IActivityLogChangeType.CREATE,
    old_value: null,
    new_value: seconds,
    client,
  });

  return { ok: true, id };
}

/**
 * Updates a time log entry inside the caller's transaction.
 * Locks the log row, verifies team ownership, and passes `[id]` as `replacedIds` to checkDailyTimeLimit.
 * Never begins, commits, rolls back, or releases `client`.
 */
export async function updateTimeLog(
  client: PoolClient,
  input: UpdateTimeLogInput
): Promise<TimeLogMutationResult> {
  const { teamId, id, timeSpentSeconds, description, startedAt } = input;
  if (!teamId || !id) {
    throw new Error("teamId and id are required");
  }

  const seconds = validateTimeSpentSeconds(timeSpentSeconds);
  const normalizedDescription = normalizeDescription(description);
  const startIso = normalizeStartedAt(startedAt);

  const lockResult = await client.query<{
    id: string;
    task_id: string;
    user_id: string;
    logged_by_timer: boolean;
    time_spent: string | number;
  }>(
    `SELECT twl.id, twl.task_id, twl.user_id, twl.logged_by_timer, twl.time_spent
       FROM task_work_log twl
       INNER JOIN tasks t ON t.id = twl.task_id
       INNER JOIN projects p ON p.id = t.project_id
      WHERE twl.id = $1 AND p.team_id = $2
      FOR UPDATE OF twl`,
    [id, teamId]
  );
  const lockedLog = lockResult.rows[0];
  if (!lockedLog) {
    throw new Error("Time log not found");
  }

  const limitCheck = await checkDailyTimeLimit(
    client,
    teamId,
    lockedLog.user_id,
    [{ start: startIso, seconds, isTimedSession: Boolean(lockedLog.logged_by_timer) }],
    [id]
  );
  if (!limitCheck.allowed) {
    return { ok: false, reason: "daily_limit" };
  }

  const updateResult = await client.query<{ id: string }>(
    `UPDATE task_work_log
        SET time_spent = $2,
            description = $3,
            created_at = $4,
            updated_at = NOW()
      WHERE id = $1
      RETURNING id`,
    [id, seconds, normalizedDescription, startIso]
  );
  const updatedId = updateResult.rows[0]?.id;
  if (!updatedId) {
    throw new Error("Time log not found");
  }

  await logTimeLogActivity({
    task_id: lockedLog.task_id,
    user_id: lockedLog.user_id,
    team_id: teamId,
    log_type: IActivityLogChangeType.UPDATE,
    old_value: lockedLog.time_spent,
    new_value: seconds,
    client,
  });

  return { ok: true, id: updatedId };
}

/**
 * Deletes a time log entry inside the caller's transaction, scoped to `teamId`.
 * Never begins, commits, rolls back, or releases `client`.
 */
export async function deleteTimeLog(
  client: PoolClient,
  input: DeleteTimeLogInput
): Promise<void> {
  const { teamId, id } = input;
  if (!teamId || !id) {
    throw new Error("teamId and id are required");
  }

  const deleteResult = await client.query<{
    task_id: string;
    user_id: string;
    time_spent: string | number;
  }>(
    `DELETE FROM task_work_log twl
      USING tasks t
      INNER JOIN projects p ON p.id = t.project_id
      WHERE twl.id = $1
        AND twl.task_id = t.id
        AND p.team_id = $2
      RETURNING twl.task_id, twl.user_id, twl.time_spent`,
    [id, teamId]
  );
  const deleted = deleteResult.rows[0];
  if (!deleted) {
    throw new Error("Time log not found");
  }

  await logTimeLogActivity({
    task_id: deleted.task_id,
    user_id: deleted.user_id,
    team_id: teamId,
    log_type: IActivityLogChangeType.DELETE,
    old_value: deleted.time_spent,
    new_value: null,
    client,
  });
}

/**
 * Broadcasts TASK_TIME_LOG_UPDATED to every connected member of the acting team.
 * Best-effort: errors are logged and never thrown after commit.
 */
export async function emitTaskTimeLogUpdated(
  teamId: string | undefined,
  taskId: string | undefined
): Promise<void> {
  if (!teamId || !taskId) return;
  try {
    const membersResult = await db.query(
      `SELECT DISTINCT u.socket_id
         FROM team_members tm
         INNER JOIN users u ON tm.user_id = u.id
        WHERE tm.team_id = $1
          AND u.socket_id IS NOT NULL`,
      [teamId]
    );
    for (const member of membersResult.rows as Array<{ socket_id?: string | null }>) {
      if (member.socket_id) {
        IO.emit(SocketEvents.TASK_TIME_LOG_UPDATED, member.socket_id, { task_id: taskId });
      }
    }
  } catch (error) {
    log_error(error);
  }
}
