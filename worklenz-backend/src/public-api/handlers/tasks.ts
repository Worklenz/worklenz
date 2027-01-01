import { Response } from "express";
import type { PoolClient } from "pg";
import db from "../../config/db";
import TasksControllerV2 from "../../controllers/tasks-controller-v2";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import {
  discardPendingAuditMirrors,
  flushPendingAuditMirrors,
  insertToActivityLogs,
} from "../../services/activity-logs/activity-logs.service";
import {
  IActivityLogAttributeTypes,
  IActivityLogChangeType,
} from "../../services/activity-logs/interfaces";
import { actorFromSessionUser, logAuditEvent } from "../../services/audit-log.service";
import { NotificationsService } from "../../services/notifications/notifications.service";
import {
  applyTaskStatusChange,
  publishTaskStatusChangeEffects,
} from "../../services/task-status-change.service";
import {
  buildMultiProjectAssigneeScopeClause,
  emitToTaskVisibleProjectMembers,
  isAssigneeScopeSessionExempt,
} from "../../shared/assignee-task-scope";
import { AUDIT_EVENT_TYPE } from "../../shared/audit-log-constants";
import { TASK_STATUS_COLOR_ALPHA } from "../../shared/constants";
import { IO } from "../../shared/io";
import { PROJECT_ROLE_PERMISSIONS } from "../../shared/organization-permissions";
import { autoAdvanceToNextPhaseByIo } from "../../shared/phase-auto-advance";
import { checkPhaseCompletionGuard } from "../../shared/phase-completion-guard";
import { checkProjectRolePermission } from "../../shared/project-role-permissions";
import { isTaskCreationRestricted } from "../../shared/task-creation-restriction";
import { syncTaskDescriptionLinks } from "../../shared/url-extractor";
import { log_error, sanitizeRichTextDescription } from "../../shared/utils";
import { SocketEvents } from "../../socket.io/events";
import { PublicApiError } from "../errors";
import { markPublicApiCommitted } from "../idempotency";
import { cursorTimestampSql, decodeCursor, encodeCursor, toDateOnly, toIsoUtc } from "../pagination";
import { descriptionToHtml, plainText, searchPatterns, toStoredText } from "../text";
import { assertStoredLength, MAX_TASK_NAME_LENGTH, createTaskBodySchema,
  listTasksQuerySchema,
  parseOrThrow,
  taskIdParamSchema,
  updateTaskBodySchema,
} from "../validation";
import { assertTaskEditable, assertWritableMember, getProjectArchiveState, getTaskWriteContext } from "./guards";
import { canViewProject, canViewTask, getAccessibleProjectIds } from "./visibility";

interface IAssigneeJson {
  id: string;
  user_id: string | null;
  name: string | null;
}

interface ITaskDbRow {
  cursor_at?: string;
  id: string;
  task_no: string | number;
  name: string;
  description: string | null;
  project_id: string;
  project_key: string;
  project_name: string;
  status_id: string | null;
  status_name: string | null;
  status_is_done: boolean | null;
  priority_id: string | null;
  priority_name: string | null;
  parent_task_id: string | null;
  assignees: IAssigneeJson[] | null;
  start_date: Date | string | null;
  end_date: Date | string | null;
  done: boolean;
  completed_at: Date | string | null;
  archived: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

interface IQueryClient {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export const TASK_SELECT_COLUMNS = `t.id,
            t.task_no,
            t.name,
            t.description,
            p.id AS project_id,
            p.key AS project_key,
            p.name AS project_name,
            t.status_id,
            ts.name AS status_name,
            COALESCE(stsc.is_done, FALSE) AS status_is_done,
            t.priority_id,
            tp.name AS priority_name,
            t.parent_task_id,
            COALESCE(
              (SELECT json_agg(json_build_object(
                        'id', tm.id,
                        'user_id', tm.user_id,
                        'name', tmiv.name
                      ) ORDER BY tmiv.name, tm.id)
                 FROM tasks_assignees ta
                 JOIN team_members tm ON tm.id = ta.team_member_id
                 LEFT JOIN team_member_info_view tmiv ON tmiv.team_member_id = tm.id
                WHERE ta.task_id = t.id),
              '[]'::json
            ) AS assignees,
            t.start_date,
            t.end_date,
            COALESCE(t.done, FALSE) AS done,
            t.completed_at,
            COALESCE(t.archived, FALSE) AS archived,
            t.created_at,
            t.updated_at`;

export const TASK_FROM_JOINS = `FROM tasks t
       JOIN projects p ON p.id = t.project_id
       LEFT JOIN task_statuses ts ON ts.id = t.status_id
       LEFT JOIN sys_task_status_categories stsc ON stsc.id = ts.category_id
       LEFT JOIN task_priorities tp ON tp.id = t.priority_id`;

export const serializeTask = (row: ITaskDbRow) => ({
  id: row.id,
  key: `${row.project_key}-${row.task_no}`,
  task_no: Number(row.task_no),
  name: plainText(row.name),
  description: row.description ?? null,
  project: {
    id: row.project_id,
    key: row.project_key,
    name: plainText(row.project_name),
  },
  status: row.status_id
    ? {
        id: row.status_id,
        name: plainText(row.status_name),
        is_done: Boolean(row.status_is_done),
      }
    : null,
  priority: row.priority_id
    ? {
        id: row.priority_id,
        name: plainText(row.priority_name),
      }
    : null,
  parent_task_id: row.parent_task_id ?? null,
  assignees: Array.isArray(row.assignees)
    ? row.assignees.map((assignee) => ({
        id: assignee.id,
        user_id: assignee.user_id ?? null,
        name: plainText(assignee.name),
      }))
    : [],
  start_date: toDateOnly(row.start_date),
  end_date: toDateOnly(row.end_date),
  completed: Boolean(row.done || row.status_is_done),
  completed_at: toIsoUtc(row.completed_at),
  archived: Boolean(row.archived),
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

export const getTaskByIdForPublicApi = async (teamId: string, taskId: string) => {
  const result = await db.query(
    `SELECT ${TASK_SELECT_COLUMNS}
       ${TASK_FROM_JOINS}
      WHERE t.id = $1
        AND p.team_id = $2
      LIMIT 1`,
    [taskId, teamId]
  );
  const row = result.rows[0] as ITaskDbRow | undefined;
  return row ? serializeTask(row) : null;
};

const assertStatusInProject = async (
  client: IQueryClient,
  teamId: string,
  projectId: string,
  statusId: string
): Promise<void> => {
  const result = await client.query(
    `SELECT id FROM task_statuses WHERE id = $1::UUID AND project_id = $2::UUID AND team_id = $3::UUID LIMIT 1`,
    [statusId, projectId, teamId]
  );
  if (!result.rows.length) {
    throw new PublicApiError(400, "invalid_request", "status_id does not belong to this project.");
  }
};

const resolveDefaultStatusId = async (
  client: IQueryClient,
  teamId: string,
  projectId: string
): Promise<string> => {
  const result = await client.query(
    `SELECT ts.id,
            COALESCE(stsc.is_todo, FALSE) AS is_todo,
            COALESCE(stsc.is_done, FALSE) AS is_done
       FROM task_statuses ts
       JOIN sys_task_status_categories stsc ON stsc.id = ts.category_id
      WHERE ts.project_id = $1::UUID
        AND ts.team_id = $2::UUID
      ORDER BY COALESCE(stsc.is_todo, FALSE) DESC,
               COALESCE(stsc.is_done, FALSE) ASC,
               ts.sort_order ASC,
               ts.id ASC
      LIMIT 1`,
    [projectId, teamId]
  );
  const statusId = result.rows[0]?.id as string | undefined;
  if (!statusId) {
    throw new PublicApiError(400, "invalid_request", "No statuses are configured for this project.");
  }
  return statusId;
};

const assertPriorityExists = async (client: IQueryClient, priorityId: string): Promise<void> => {
  const result = await client.query(
    `SELECT id FROM task_priorities WHERE id = $1::UUID LIMIT 1`,
    [priorityId]
  );
  if (!result.rows.length) {
    throw new PublicApiError(400, "invalid_request", "Invalid priority_id.");
  }
};

const assertParentTaskInProject = async (
  client: IQueryClient,
  teamId: string,
  projectId: string,
  parentTaskId: string,
  selfTaskId?: string
): Promise<void> => {
  if (selfTaskId && parentTaskId === selfTaskId) {
    throw new PublicApiError(400, "invalid_request", "A task cannot be its own parent.");
  }
  const result = await client.query(
    `SELECT t.id
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
      WHERE t.id = $1::UUID
        AND t.project_id = $2::UUID
        AND p.team_id = $3::UUID
      LIMIT 1`,
    [parentTaskId, projectId, teamId]
  );
  if (!result.rows.length) {
    throw new PublicApiError(400, "invalid_request", "parent_task_id does not belong to this project.");
  }
};

const validateAssigneesInProject = async (
  client: IQueryClient,
  teamId: string,
  projectId: string,
  assigneeIds: string[]
): Promise<string[]> => {
  const uniqueIds = Array.from(new Set(assigneeIds));
  if (!uniqueIds.length) return [];

  const result = await client.query(
    `SELECT tm.id
       FROM team_members tm
       JOIN project_members pm ON pm.team_member_id = tm.id
      WHERE tm.team_id = $1::UUID
        AND tm.active IS TRUE
        AND pm.project_id = $2::UUID
        AND tm.id = ANY($3::UUID[])`,
    [teamId, projectId, uniqueIds]
  );
  if (result.rows.length !== uniqueIds.length) {
    throw new PublicApiError(
      400,
      "invalid_request",
      "One or more assignee_ids are not active members of this project."
    );
  }
  return uniqueIds;
};

const notifyProjectTaskUpdate = (projectId: string, taskId: string): void => {
  try {
    const io = IO.getInstance();
    if (!io) return;
    void emitToTaskVisibleProjectMembers(
      io,
      projectId,
      taskId,
      SocketEvents.PROJECT_UPDATES_AVAILABLE.toString(),
      {}
    );
  } catch (error) {
    log_error(error);
  }
};

export const listTasks = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  const query = parseOrThrow(listTasksQuerySchema, req.query);

  // Determine sort column and bind it in the cursor so cursors cannot cross sort modes.
  const sortField = query.completed_since
    ? "completed_at"
    : query.updated_since
      ? "updated_at"
      : "created_at";
  const sortKey = `${sortField}_desc`;
  const cursor = decodeCursor(query.cursor, sortKey);

  if (query.project_id) {
    const visible = await canViewProject(user, query.project_id);
    if (!visible) {
      throw new PublicApiError(404, "not_found", "Project not found.");
    }
  }

  const visibleProjectIds = query.project_id
    ? [query.project_id]
    : await getAccessibleProjectIds(user);

  if (!visibleProjectIds.length) {
    return res.status(200).json({ data: [], next_cursor: null });
  }

  // $1 = team_id, $2 = user_id, $3 = visible project IDs
  const params: unknown[] = [auth.teamId, user.id, visibleProjectIds];
  const conditions: string[] = [
    "p.team_id = $1",
    "p.id = ANY($3::UUID[])",
    // Not every filter below uses $2, and PostgreSQL rejects a parameter it cannot type.
    "$2::UUID IS NOT NULL",
  ];

  if (!query.include_archived) {
    conditions.push("t.archived IS FALSE");
    if (!query.project_id) {
      conditions.push("COALESCE(p.archived_for_team, FALSE) = FALSE");
      conditions.push(
        "NOT EXISTS (SELECT 1 FROM archived_projects ap WHERE ap.project_id = p.id AND ap.user_id = $2)"
      );
    }
  }

  const assigneeScopeClause = buildMultiProjectAssigneeScopeClause(
    "t.id",
    2,
    isAssigneeScopeSessionExempt(user)
  );
  if (assigneeScopeClause) {
    conditions.push(assigneeScopeClause.replace(/^\s*AND\s+/i, ""));
  }

  if (query.status_id) {
    params.push(query.status_id);
    conditions.push(`t.status_id = $${params.length}`);
  }

  if (query.assignee_id) {
    params.push(query.assignee_id);
    conditions.push(
      `EXISTS (SELECT 1 FROM tasks_assignees ta WHERE ta.task_id = t.id AND ta.team_member_id = $${params.length})`
    );
  }

  if (query.search) {
    params.push(searchPatterns(query.search));
    conditions.push(`(t.name ILIKE ANY($${params.length}::text[]) OR (p.key || '-' || t.task_no::text) ILIKE ANY($${params.length}::text[]))`);
  }

  if (query.created_since) {
    params.push(query.created_since);
    conditions.push(`t.created_at >= $${params.length}::timestamptz`);
  }

  if (query.updated_since) {
    params.push(query.updated_since);
    conditions.push(`t.updated_at >= $${params.length}::timestamptz`);
  }

  if (query.completed_since) {
    params.push(query.completed_since);
    conditions.push(`t.completed_at IS NOT NULL AND t.completed_at >= $${params.length}::timestamptz`);
  }

  const sortColumn = `t.${sortField}`;
  if (cursor) {
    params.push(cursor.t, cursor.id);
    conditions.push(
      `(${sortColumn} < $${params.length - 1}::timestamptz OR (${sortColumn} = $${params.length - 1}::timestamptz AND t.id < $${params.length}::uuid))`
    );
  }

  params.push(query.limit + 1);
  const limitParam = params.length;

  const result = await db.query(
    `SELECT ${cursorTimestampSql(sortColumn)} AS cursor_at,
            ${TASK_SELECT_COLUMNS}
       ${TASK_FROM_JOINS}
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${sortColumn} DESC, t.id DESC
      LIMIT $${limitParam}`,
    params
  );

  const rows = result.rows as ITaskDbRow[];
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];

  return res.status(200).json({
    data: page.map(serializeTask),
    next_cursor:
      hasMore && last?.cursor_at
        ? encodeCursor(sortKey, last.cursor_at, last.id)
        : null,
  });
};

export const createTask = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  await assertWritableMember(user, auth.teamId);

  const body = parseOrThrow(createTaskBodySchema, req.body);

  const visible = await canViewProject(user, body.project_id);
  if (!visible) {
    throw new PublicApiError(404, "not_found", "Project not found.");
  }

  const archiveState = await getProjectArchiveState(body.project_id, auth.teamId, user.id);
  if (!archiveState) {
    throw new PublicApiError(404, "not_found", "Project not found.");
  }
  if (archiveState.archived) {
    throw new PublicApiError(403, "forbidden", "Cannot create tasks in an archived project.");
  }

  const perm = await checkProjectRolePermission(
    user.id,
    body.project_id,
    PROJECT_ROLE_PERMISSIONS.CREATE_TASKS
  );
  if (!perm.allowed) {
    throw new PublicApiError(
      403,
      "forbidden",
      "You do not have permission to create tasks in this project."
    );
  }

  if (await isTaskCreationRestricted(user.id, body.project_id)) {
    throw new PublicApiError(
      403,
      "forbidden",
      "Task creation is restricted. Please contact admin for access."
    );
  }

  // A subtask makes its parent visible to whoever it is assigned to, so a hidden parent must look
  // the same as one that does not exist.
  if (body.parent_task_id && !(await canViewTask(user, body.parent_task_id))) {
    throw new PublicApiError(400, "invalid_request", "parent_task_id does not belong to this project.");
  }

  const sanitizedName = toStoredText(body.name);
  if (!sanitizedName) {
    throw new PublicApiError(
      400,
      "invalid_request",
      "Task name cannot be empty."
    );
  }
  assertStoredLength("name", sanitizedName, MAX_TASK_NAME_LENGTH);

  const sanitizedDescription =
    body.description === undefined || body.description === null
      ? null
      : sanitizeRichTextDescription(descriptionToHtml(body.description));

  const client = await db.pool.connect();
  let transactionStarted = false;
  let createdTaskId: string;
  let assignedMembers: Array<{ user_id?: string; team_id?: string }> = [];

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const statusId = body.status_id
      ? (await assertStatusInProject(client, auth.teamId, body.project_id, body.status_id), body.status_id)
      : await resolveDefaultStatusId(client, auth.teamId, body.project_id);

    if (body.priority_id) {
      await assertPriorityExists(client, body.priority_id);
    }

    if (body.parent_task_id) {
      await assertParentTaskInProject(client, auth.teamId, body.project_id, body.parent_task_id);
    }

    const assigneeIds = body.assignee_ids
      ? await validateAssigneesInProject(client, auth.teamId, body.project_id, body.assignee_ids)
      : [];

    const payload: Record<string, unknown> = {
      project_id: body.project_id,
      team_id: auth.teamId,
      reporter_id: user.id,
      name: sanitizedName,
      description: sanitizedDescription,
      status_id: statusId,
      priority_id: body.priority_id ?? null,
      parent_task_id: body.parent_task_id ?? null,
      start: body.start_date ? `${body.start_date}T00:00:00.000Z` : null,
      end: body.end_date ? `${body.end_date}T23:59:59.000Z` : null,
      total_minutes: 0,
      assignees: assigneeIds,
      attachments: [],
      labels: [],
    };

    const result = await client.query(`SELECT create_task($1) AS task;`, [JSON.stringify(payload)]);
    const data = result.rows[0]?.task as
      | { task?: { id?: string }; assignees?: Array<{ user_id?: string; team_id?: string }> }
      | undefined;
    const taskId = data?.task?.id;
    if (!taskId) {
      throw new Error("Failed to create task.");
    }

    createdTaskId = taskId;

    // The trigger that sets completed_at only runs when a status changes, not on insert.
    await client.query(
      `UPDATE tasks t
          SET completed_at = CURRENT_TIMESTAMP, progress_value = 100, manual_progress = TRUE
         FROM task_statuses s
         JOIN sys_task_status_categories c ON c.id = s.category_id
        WHERE t.id = $1::UUID AND s.id = t.status_id AND c.is_done IS TRUE`,
      [taskId]
    );
    assignedMembers = Array.isArray(data?.assignees) ? data.assignees : [];

    await client.query("COMMIT");
    transactionStarted = false;
    markPublicApiCommitted(res);
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(log_error);
    }
    throw error;
  } finally {
    client.release();
  }

  logAuditEvent({
    organizationId: auth.organizationId,
    teamId: auth.teamId,
    actor: actorFromSessionUser(user),
    eventType: AUDIT_EVENT_TYPE.TASK_CREATED.id,
    description: `Created task "${sanitizedName}"`,
  });

  // Post-commit best-effort notifications, link extraction, and socket updates.
  try {
    for (const member of assignedMembers) {
      if (member.user_id && member.team_id) {
        void NotificationsService.createTaskUpdate(
          "ASSIGN",
          user.id,
          createdTaskId,
          member.user_id,
          member.team_id
        );
      }
    }
  } catch (error) {
    log_error(error);
  }

  if (sanitizedDescription) {
    try {
      void syncTaskDescriptionLinks(
        body.project_id,
        createdTaskId,
        auth.teamId,
        sanitizedDescription,
        user.id
      );
    } catch (error) {
      log_error(error);
    }
  }

  notifyProjectTaskUpdate(body.project_id, createdTaskId);

  const created = await getTaskByIdForPublicApi(auth.teamId, createdTaskId);
  if (!created) {
    throw new PublicApiError(500, "internal_error", "Internal server error.");
  }

  return res.status(201).json(created);
};

interface IAssigneeMemberMeta {
  team_member_id: string;
  user_id: string | null;
  team_id: string;
  name: string | null;
}

const loadAssigneeMeta = async (
  client: PoolClient,
  teamMemberIds: string[]
): Promise<Map<string, IAssigneeMemberMeta>> => {
  const map = new Map<string, IAssigneeMemberMeta>();
  if (!teamMemberIds.length) return map;
  const result = await client.query(
    `SELECT tm.id AS team_member_id, tm.user_id, tm.team_id, tmiv.name
       FROM team_members tm
       LEFT JOIN team_member_info_view tmiv ON tmiv.team_member_id = tm.id
      WHERE tm.id = ANY($1::UUID[])`,
    [teamMemberIds]
  );
  for (const row of result.rows as IAssigneeMemberMeta[]) {
    map.set(row.team_member_id, row);
  }
  return map;
};

export const updateTask = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  await assertWritableMember(user, auth.teamId);

  const { id: taskId } = parseOrThrow(taskIdParamSchema, req.params);
  const body = parseOrThrow(updateTaskBodySchema, req.body);

  const visible = await canViewTask(user, taskId);
  if (!visible) {
    throw new PublicApiError(404, "not_found", "Task not found.");
  }

  const taskCtx = await getTaskWriteContext(taskId, auth.teamId, user.id);
  if (!taskCtx) {
    throw new PublicApiError(404, "not_found", "Task not found.");
  }
  if (taskCtx.project_archived || taskCtx.archived) {
    throw new PublicApiError(403, "forbidden", "Cannot update an archived task or project.");
  }

  const perm = await checkProjectRolePermission(
    user.id,
    taskCtx.project_id,
    PROJECT_ROLE_PERMISSIONS.EDIT_TASKS
  );
  if (!perm.allowed) {
    throw new PublicApiError(
      403,
      "forbidden",
      "You do not have permission to edit tasks in this project."
    );
  }

  if (await isTaskCreationRestricted(user.id, taskCtx.project_id)) {
    throw new PublicApiError(
      403,
      "forbidden",
      "Task modification is restricted. Please contact admin for access."
    );
  }

  await assertTaskEditable(user, taskId);

  let sanitizedName: string | undefined;
  if (body.name !== undefined) {
    sanitizedName = toStoredText(body.name);
    if (!sanitizedName) {
      throw new PublicApiError(
        400,
        "invalid_request",
        "Task name cannot be empty."
      );
    }
    assertStoredLength("name", sanitizedName, MAX_TASK_NAME_LENGTH);
  }

  const sanitizedDescription: string | null | undefined =
    body.description === undefined
      ? undefined
      : body.description === null
        ? null
        : sanitizeRichTextDescription(descriptionToHtml(body.description));

  // Pre-transaction guards for status change (dependency check & phase completion guard).
  if (body.status_id !== undefined) {
    await assertStatusInProject(db, auth.teamId, taskCtx.project_id, body.status_id);
    if (body.status_id !== taskCtx.status_id) {
      const canContinue = await TasksControllerV2.checkForCompletedDependencies(taskId, body.status_id);
      if (!canContinue) {
        throw new PublicApiError(
          409,
          "conflict",
          "Task has incomplete dependencies and cannot be marked as done."
        );
      }

      const phaseGuard = await checkPhaseCompletionGuard(user.id, taskId, body.status_id);
      if (phaseGuard.blocked) {
        const blocker = phaseGuard.blockerName
          ? ` Only ${phaseGuard.blockerName} or an admin can mark this task as done.`
          : "";
        throw new PublicApiError(
          403,
          "forbidden",
          `Phase completion guard blocked this status change.${blocker}`
        );
      }
    }
  }

  const client = await db.pool.connect();
  let transactionStarted = false;
  let statusChangeOutcome: Awaited<ReturnType<typeof applyTaskStatusChange>> | null = null;
  let oldStatusId: string | null = null;
  let statusChanged = false;
  let addedAssigneeMeta: IAssigneeMemberMeta[] = [];
  let removedAssigneeMeta: IAssigneeMemberMeta[] = [];
  let newStatusName: string | null = null;
  let projectId = taskCtx.project_id;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const lockResult = await client.query(
      `SELECT t.id,
              t.project_id,
              t.name,
              t.description,
              t.status_id,
              t.priority_id,
              t.start_date,
              t.end_date,
              t.parent_task_id,
              COALESCE(t.archived, FALSE) AS archived
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
        WHERE t.id = $1::UUID
          AND p.team_id = $2::UUID
        FOR UPDATE OF t`,
      [taskId, auth.teamId]
    );
    const locked = lockResult.rows[0] as
      | {
          id: string;
          project_id: string;
          name: string;
          description: string | null;
          status_id: string | null;
          priority_id: string | null;
          start_date: Date | string | null;
          end_date: Date | string | null;
          parent_task_id: string | null;
          archived: boolean;
        }
      | undefined;
    if (!locked) {
      throw new PublicApiError(404, "not_found", "Task not found.");
    }
    if (locked.archived) {
      throw new PublicApiError(403, "forbidden", "Cannot update an archived task.");
    }
    // Permissions were checked for the project the task was in before it was locked.
    if (locked.project_id !== taskCtx.project_id) {
      throw new PublicApiError(409, "conflict", "The task was just moved to another project. Please retry.");
    }
    projectId = locked.project_id;
    oldStatusId = locked.status_id;

    // Validate foreign keys inside the transaction so nothing is partially applied.
    if (body.status_id !== undefined) {
      await assertStatusInProject(client, auth.teamId, projectId, body.status_id);
    }
    if (body.priority_id !== undefined) {
      await assertPriorityExists(client, body.priority_id);
    }
    const nextAssigneeIds =
      body.assignee_ids !== undefined
        ? await validateAssigneesInProject(client, auth.teamId, projectId, body.assignee_ids)
        : undefined;

    // Validate effective date range after merging with existing values.
    const existingStart = toDateOnly(locked.start_date);
    const existingEnd = toDateOnly(locked.end_date);
    const effectiveStart = body.start_date === undefined ? existingStart : body.start_date;
    const effectiveEnd = body.end_date === undefined ? existingEnd : body.end_date;
    if (effectiveStart && effectiveEnd && effectiveEnd < effectiveStart) {
      throw new PublicApiError(400, "invalid_request", "end_date must be on or after start_date.");
    }

    // Build scalar UPDATE dynamically with parameterized values.
    const sets: string[] = [];
    const params: unknown[] = [taskId];

    if (sanitizedName !== undefined) {
      params.push(sanitizedName);
      sets.push(`name = $${params.length}`);
    }
    if (sanitizedDescription !== undefined) {
      params.push(sanitizedDescription);
      sets.push(`description = $${params.length}`);
    }
    if (body.priority_id !== undefined) {
      params.push(body.priority_id);
      sets.push(`priority_id = $${params.length}::UUID`);
    }
    if (body.start_date !== undefined) {
      params.push(body.start_date ? `${body.start_date}T00:00:00.000Z` : null);
      sets.push(`start_date = $${params.length}::TIMESTAMPTZ`);
    }
    if (body.end_date !== undefined) {
      params.push(body.end_date ? `${body.end_date}T23:59:59.000Z` : null);
      sets.push(`end_date = $${params.length}::TIMESTAMPTZ`);
    }

    if (sets.length > 0) {
      sets.push("updated_at = NOW()");
      await client.query(`UPDATE tasks SET ${sets.join(", ")} WHERE id = $1::UUID`, params);
    }

    // Log scalar field changes atomically inside the transaction.
    if (sanitizedName !== undefined && sanitizedName !== locked.name) {
      await insertToActivityLogs({
        task_id: taskId,
        team_id: auth.teamId,
        project_id: projectId,
        user_id: user.id,
        attribute_type: IActivityLogAttributeTypes.NAME,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: locked.name,
        new_value: sanitizedName,
        client,
      });
    }
    if (
      sanitizedDescription !== undefined &&
      (sanitizedDescription ?? "") !== (locked.description ?? "")
    ) {
      await insertToActivityLogs({
        task_id: taskId,
        team_id: auth.teamId,
        project_id: projectId,
        user_id: user.id,
        attribute_type: IActivityLogAttributeTypes.DESCRIPTION,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: locked.description ?? null,
        new_value: sanitizedDescription ?? null,
        client,
      });
    }
    if (body.priority_id !== undefined && body.priority_id !== locked.priority_id) {
      await insertToActivityLogs({
        task_id: taskId,
        team_id: auth.teamId,
        project_id: projectId,
        user_id: user.id,
        attribute_type: IActivityLogAttributeTypes.PRIORITY,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: locked.priority_id,
        new_value: body.priority_id,
        client,
      });
    }
    if (body.start_date !== undefined && body.start_date !== existingStart) {
      await insertToActivityLogs({
        task_id: taskId,
        team_id: auth.teamId,
        project_id: projectId,
        user_id: user.id,
        attribute_type: IActivityLogAttributeTypes.START_DATE,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: existingStart,
        new_value: body.start_date,
        client,
      });
    }
    if (body.end_date !== undefined && body.end_date !== existingEnd) {
      await insertToActivityLogs({
        task_id: taskId,
        team_id: auth.teamId,
        project_id: projectId,
        user_id: user.id,
        attribute_type: IActivityLogAttributeTypes.END_DATE,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: existingEnd,
        new_value: body.end_date,
        client,
      });
    }

    // Apply status change side effects (completed_at, progress) inside the same transaction.
    if (body.status_id !== undefined && body.status_id !== locked.status_id) {
      statusChanged = true;
      statusChangeOutcome = await applyTaskStatusChange(client, {
        userId: user.id,
        taskId,
        newStatusId: body.status_id,
      });

      const statusNameRes = await client.query(`SELECT name FROM task_statuses WHERE id = $1::UUID`, [
        body.status_id,
      ]);
      newStatusName = (statusNameRes.rows[0]?.name as string | undefined) ?? null;

      await insertToActivityLogs({
        task_id: taskId,
        team_id: auth.teamId,
        project_id: projectId,
        user_id: user.id,
        attribute_type: IActivityLogAttributeTypes.STATUS,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: locked.status_id,
        new_value: body.status_id,
        client,
      });

      if (statusChangeOutcome.progressUpdatedTo100) {
        await insertToActivityLogs({
          task_id: taskId,
          team_id: auth.teamId,
          project_id: projectId,
          user_id: user.id,
          attribute_type: IActivityLogAttributeTypes.PROGRESS,
          log_type: IActivityLogChangeType.UPDATE,
          old_value:
            statusChangeOutcome.previousProgress !== null
              ? String(statusChangeOutcome.previousProgress)
              : "0",
          new_value: "100",
          client,
        });
      }

      if (sets.length === 0) {
        await client.query(`UPDATE tasks SET updated_at = NOW() WHERE id = $1::UUID`, [taskId]);
      }
    }

    // Replace assignee set atomically inside the same transaction.
    if (nextAssigneeIds !== undefined) {
      const currentRes = await client.query(
        `SELECT team_member_id FROM tasks_assignees WHERE task_id = $1::UUID`,
        [taskId]
      );
      const currentIds = (currentRes.rows as Array<{ team_member_id: string }>).map(
        (r) => r.team_member_id
      );
      const currentSet = new Set(currentIds);
      const nextSet = new Set(nextAssigneeIds);

      const toAdd = nextAssigneeIds.filter((id) => !currentSet.has(id));
      const toRemove = currentIds.filter((id) => !nextSet.has(id));

      if (toRemove.length > 0) {
        await client.query(
          `DELETE FROM tasks_assignees WHERE task_id = $1::UUID AND team_member_id = ANY($2::UUID[])`,
          [taskId, toRemove]
        );
      }

      for (const memberId of toAdd) {
        await client.query(
          `SELECT create_task_assignee($1::UUID, $2::UUID, $3::UUID, $4::UUID);`,
          [memberId, projectId, taskId, user.id]
        );
      }

      if (toAdd.length > 0 || toRemove.length > 0) {
        const metaMap = await loadAssigneeMeta(client, [...toAdd, ...toRemove]);
        addedAssigneeMeta = toAdd
          .map((id) => metaMap.get(id))
          .filter((m): m is IAssigneeMemberMeta => Boolean(m));
        removedAssigneeMeta = toRemove
          .map((id) => metaMap.get(id))
          .filter((m): m is IAssigneeMemberMeta => Boolean(m));

        for (const meta of addedAssigneeMeta) {
          await insertToActivityLogs({
            task_id: taskId,
            team_id: auth.teamId,
            project_id: projectId,
            user_id: user.id,
            attribute_type: IActivityLogAttributeTypes.ASSIGNEES,
            log_type: IActivityLogChangeType.ASSIGN,
            old_value: null,
            new_value: meta.user_id,
            next_string: meta.name,
            client,
          });
        }
        for (const meta of removedAssigneeMeta) {
          await insertToActivityLogs({
            task_id: taskId,
            team_id: auth.teamId,
            project_id: projectId,
            user_id: user.id,
            attribute_type: IActivityLogAttributeTypes.ASSIGNEES,
            log_type: IActivityLogChangeType.UNASSIGN,
            old_value: meta.user_id,
            new_value: null,
            next_string: meta.name,
            client,
          });
        }

        if (sets.length === 0 && !statusChanged) {
          await client.query(`UPDATE tasks SET updated_at = NOW() WHERE id = $1::UUID`, [taskId]);
        }
      }
    }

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

  // Post-commit best-effort notifications, history, phase auto-advance, and live updates.
  if (statusChanged && statusChangeOutcome && body.status_id) {
    const changeResponse = statusChangeOutcome.changeResponse;
    await publishTaskStatusChangeEffects({
      userId: user.id,
      actorName: user.name ?? null,
      taskId,
      projectId,
      teamId: auth.teamId,
      oldStatusId,
      newStatusId: body.status_id,
      changeResponse,
      skipActivityLogs: true,
    });

    try {
      const io = IO.getInstance();
      if (io) {
        void emitToTaskVisibleProjectMembers(
          io,
          projectId,
          taskId,
          SocketEvents.TASK_STATUS_CHANGE.toString(),
          {
            id: taskId,
            status_id: body.status_id,
            status_name: newStatusName,
            color_code: (changeResponse.color_code || "") + TASK_STATUS_COLOR_ALPHA,
            color_code_dark: changeResponse.color_code_dark,
            completed_at: changeResponse.completed_at,
            statusCategory: changeResponse.status_category,
            completed_deps: true,
          }
        );
      }
    } catch (error) {
      log_error(error);
    }

    if (changeResponse.status_category?.is_done) {
      await autoAdvanceToNextPhaseByIo(taskId, user.id);
    }
  }

  try {
    for (const member of addedAssigneeMeta) {
      if (member.user_id) {
        void NotificationsService.createTaskUpdate(
          "ASSIGN",
          user.id,
          taskId,
          member.user_id,
          member.team_id
        );
      }
    }
    for (const member of removedAssigneeMeta) {
      if (member.user_id) {
        void NotificationsService.createTaskUpdate(
          "UNASSIGN",
          user.id,
          taskId,
          member.user_id,
          member.team_id
        );
      }
    }
  } catch (error) {
    log_error(error);
  }

  if (sanitizedDescription !== undefined) {
    try {
      void syncTaskDescriptionLinks(
        projectId,
        taskId,
        auth.teamId,
        sanitizedDescription || "",
        user.id
      );
    } catch (error) {
      log_error(error);
    }
  }

  notifyProjectTaskUpdate(projectId, taskId);

  const updated = await getTaskByIdForPublicApi(auth.teamId, taskId);
  if (!updated) {
    throw new PublicApiError(500, "internal_error", "Internal server error.");
  }

  return res.status(200).json(updated);
};
