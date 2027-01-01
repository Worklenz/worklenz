import { Response } from "express";
import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { discardPendingAuditMirrors, flushPendingAuditMirrors } from "../../services/activity-logs/activity-logs.service";
import { createTimeLog, emitTaskTimeLogUpdated } from "../../services/task-work-log.service";
import {
  buildTimeEntriesScopePredicate,
  resolveTimeEntriesVisibilityScope,
} from "../../shared/time-entries-visibility";
import { getBackdateViolation } from "../../shared/timelog-backdate-restriction";
import { getProjectStartDateViolation } from "../../shared/timelog-project-date-restriction";
import { log_error } from "../../shared/utils";
import { PublicApiError } from "../errors";
import { markPublicApiCommitted } from "../idempotency";
import { cursorTimestampSql, decodeCursor, encodeCursor, toIsoUtc } from "../pagination";
import { plainText } from "../text";
import {
  createTaskTimeLogBodySchema,
  listTimeLogsQuerySchema,
  parseOrThrow,
  taskIdParamSchema,
} from "../validation";
import { assertTaskEditable, assertWritableMember, getTaskWriteContext } from "./guards";
import { canViewProject, canViewTask, getAccessibleProjectIds } from "./visibility";

/**
 * When the log was added. Logs from before recorded_at existed use their work date, but never one
 * later than their last change: a work date can be in the future, which would hide newer logs.
 */
const RECORDED_AT_SQL = "COALESCE(twl.recorded_at, LEAST(twl.created_at, twl.updated_at))";

interface ITimeLogDbRow {
  cursor_at?: string;
  id: string;
  task_id: string;
  task_no: string | number;
  task_name: string;
  project_id: string;
  project_key: string;
  project_name: string;
  user_id: string;
  user_name: string | null;
  time_spent: string | number;
  description: string | null;
  logged_by_timer: boolean;
  created_at: Date | string;
  recorded_at: Date | string;
  updated_at: Date | string;
}

export const TIME_LOG_SELECT_COLUMNS = `twl.id,
            twl.task_id,
            t.task_no,
            t.name AS task_name,
            p.id AS project_id,
            p.key AS project_key,
            p.name AS project_name,
            twl.user_id,
            u.name AS user_name,
            twl.time_spent,
            twl.description,
            COALESCE(twl.logged_by_timer, FALSE) AS logged_by_timer,
            twl.created_at,
            ${RECORDED_AT_SQL} AS recorded_at,
            twl.updated_at`;

export const TIME_LOG_FROM_JOINS = `FROM task_work_log twl
       JOIN tasks t ON t.id = twl.task_id
       JOIN projects p ON p.id = t.project_id
       LEFT JOIN users u ON u.id = twl.user_id`;

export const serializeTimeLog = (row: ITimeLogDbRow) => ({
  id: row.id,
  task: {
    id: row.task_id,
    key: `${row.project_key}-${row.task_no}`,
    name: plainText(row.task_name),
  },
  project: {
    id: row.project_id,
    name: plainText(row.project_name),
  },
  user: {
    id: row.user_id,
    name: plainText(row.user_name),
  },
  seconds: Number(row.time_spent),
  // Stored exactly as typed, unlike names and comments.
  description: row.description,
  logged_by_timer: Boolean(row.logged_by_timer),
  logged_at: toIsoUtc(row.created_at),
  created_at: toIsoUtc(row.recorded_at),
  updated_at: toIsoUtc(row.updated_at),
});

export const getTimeLogByIdForPublicApi = async (teamId: string, timeLogId: string) => {
  const result = await db.query(
    `SELECT ${TIME_LOG_SELECT_COLUMNS}
       ${TIME_LOG_FROM_JOINS}
      WHERE twl.id = $1
        AND p.team_id = $2
      LIMIT 1`,
    [timeLogId, teamId]
  );
  const row = result.rows[0] as ITimeLogDbRow | undefined;
  return row ? serializeTimeLog(row) : null;
};

/**
 * Reuses resolveTimeEntriesVisibilityScope / buildTimeEntriesScopePredicate from
 * src/shared/time-entries-visibility.ts:
 * - Owner/Admin: all logs in their team
 * - Team Lead / PM: own logs + logs in projects where they are Team Lead or PM
 * - Regular member: own logs only
 */
export const listTimeLogs = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  const query = parseOrThrow(listTimeLogsQuerySchema, req.query);
  // Ordered by work date, or by when they were added for clients that ask what is new.
  const sortColumn = query.created_since ? RECORDED_AT_SQL : "twl.created_at";
  const sortKey = query.created_since ? "recorded_at_desc" : "created_at_desc";
  const cursor = decodeCursor(query.cursor, sortKey);

  if (query.project_id) {
    const visible = await canViewProject(user, query.project_id);
    if (!visible) {
      throw new PublicApiError(404, "not_found", "Project not found.");
    }
  }

  if (query.task_id) {
    const visible = await canViewTask(user, query.task_id);
    if (!visible) {
      throw new PublicApiError(404, "not_found", "Task not found.");
    }
  }

  const visibleProjectIds = query.project_id
    ? [query.project_id]
    : await getAccessibleProjectIds(user);

  if (!visibleProjectIds.length) {
    return res.status(200).json({ data: [], next_cursor: null });
  }

  // $1 = user_id, $2 = team_id, $3 = visible project IDs
  const params: unknown[] = [user.id, auth.teamId, visibleProjectIds];
  const visibilityScope = await resolveTimeEntriesVisibilityScope(req);
  const scopePredicate = buildTimeEntriesScopePredicate("all", 1, "t.project_id", visibilityScope, params);

  const conditions: string[] = [
    scopePredicate.clause,
    "p.team_id = $2",
    "p.id = ANY($3::UUID[])",
    "t.archived IS FALSE",
    "COALESCE(p.archived_for_team, FALSE) = FALSE",
    "NOT EXISTS (SELECT 1 FROM archived_projects ap WHERE ap.project_id = p.id AND ap.user_id = $1)",
  ];

  if (query.task_id) {
    params.push(query.task_id);
    conditions.push(`twl.task_id = $${params.length}`);
  }

  if (query.user_id) {
    params.push(query.user_id);
    conditions.push(`twl.user_id = $${params.length}`);
  }

  if (query.date_from) {
    params.push(query.date_from);
    conditions.push(`twl.created_at >= ($${params.length}::date AT TIME ZONE 'UTC')`);
  }

  if (query.date_to) {
    params.push(query.date_to);
    conditions.push(`twl.created_at < (($${params.length}::date + INTERVAL '1 day') AT TIME ZONE 'UTC')`);
  }

  if (query.created_since) {
    params.push(query.created_since);
    conditions.push(`${sortColumn} >= $${params.length}::timestamptz`);
  }

  if (cursor) {
    params.push(cursor.t, cursor.id);
    conditions.push(
      `(${sortColumn} < $${params.length - 1}::timestamptz OR (${sortColumn} = $${params.length - 1}::timestamptz AND twl.id < $${params.length}::uuid))`
    );
  }

  params.push(query.limit + 1);
  const limitParam = params.length;

  const result = await db.query(
    `SELECT ${cursorTimestampSql(sortColumn)} AS cursor_at,
            ${TIME_LOG_SELECT_COLUMNS}
       ${TIME_LOG_FROM_JOINS}
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${sortColumn} DESC, twl.id DESC
      LIMIT $${limitParam}`,
    params
  );

  const rows = result.rows as ITimeLogDbRow[];
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];

  return res.status(200).json({
    data: page.map(serializeTimeLog),
    next_cursor: hasMore && last?.cursor_at ? encodeCursor(sortKey, last.cursor_at, last.id) : null,
  });
};

export const createTaskTimeLog = async (
  req: IWorkLenzRequest,
  res: Response
): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  await assertWritableMember(user, auth.teamId);

  const { id: taskId } = parseOrThrow(taskIdParamSchema, req.params);
  const body = parseOrThrow(createTaskTimeLogBodySchema, req.body);

  const visible = await canViewTask(user, taskId);
  if (!visible) {
    throw new PublicApiError(404, "not_found", "Task not found.");
  }

  const taskCtx = await getTaskWriteContext(taskId, auth.teamId, user.id);
  if (!taskCtx) {
    throw new PublicApiError(404, "not_found", "Task not found.");
  }
  if (taskCtx.project_archived || taskCtx.archived) {
    throw new PublicApiError(403, "forbidden", "Cannot log time on an archived task or project.");
  }

  await assertTaskEditable(user, taskId);

  const loggedAtIso = (() => {
    if (!body.logged_at) return new Date().toISOString();
    if (/^\d{4}-\d{2}-\d{2}$/.test(body.logged_at)) {
      return `${body.logged_at}T00:00:00.000Z`;
    }
    return new Date(body.logged_at).toISOString();
  })();

  const projectViolation = await getProjectStartDateViolation({
    taskId,
    workLogId: null,
    formattedStart: loggedAtIso,
    userId: user.id,
  });
  if (projectViolation) {
    throw new PublicApiError(400, "invalid_request", projectViolation);
  }

  const backdateViolation = await getBackdateViolation(
    loggedAtIso,
    user.id,
    auth.teamId,
    null
  );
  if (backdateViolation) {
    throw new PublicApiError(400, "invalid_request", backdateViolation);
  }

  const client = await db.pool.connect();
  let transactionStarted = false;
  let createdId: string;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const result = await createTimeLog(client, {
      teamId: auth.teamId,
      taskId,
      userId: auth.userId,
      timeSpentSeconds: body.seconds,
      description: body.description ?? null,
      startedAt: loggedAtIso,
    });

    if (!result.ok) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      throw new PublicApiError(
        400,
        "invalid_request",
        "Daily time limit of 24 hours exceeded."
      );
    }

    createdId = result.id;
    await client.query("COMMIT");
    transactionStarted = false;
    flushPendingAuditMirrors(client);
    markPublicApiCommitted(res);
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(log_error);
    }
    throw error;
  } finally {
    discardPendingAuditMirrors(client);
    client.release();
  }

  // Post-commit best-effort socket broadcast.
  void emitTaskTimeLogUpdated(auth.teamId, taskId);

  const created = await getTimeLogByIdForPublicApi(auth.teamId, createdId);
  if (!created) {
    throw new PublicApiError(500, "internal_error", "Internal server error.");
  }

  return res.status(201).json(created);
};
