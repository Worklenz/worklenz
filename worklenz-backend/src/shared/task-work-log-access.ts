/**
 * Who may edit/delete a task time log:
 * - the log owner
 * - team Owner/Admin
 * - Project Manager on the log's project (Phase 0: full task actions on that project)
 *
 * Moving a log (`new_task_id`) also requires destination-task authorization —
 * same team boundary + VIEW_PROJECT + canUserEditTask — so reassignment cannot
 * cross teams or land on tasks the actor cannot log time against.
 */

import { PoolClient } from "pg";
import db from "../config/db";
import { IPassportSession } from "../interfaces/passport-session";
import { canUserEditTask } from "./assignee-task-scope";
import { PROJECT_ROLE_PERMISSIONS } from "./organization-permissions";
import { getProjectAccess } from "./project-access";
import { checkProjectRolePermission } from "./project-role-permissions";
import { hasTeamAdminPrivileges } from "./team-permissions";
import { log_error } from "./utils";

export interface TaskWorkLogManageContext {
  id: string;
  task_id: string;
  user_id: string;
  project_id: string;
  team_id: string | null;
  canManage: boolean;
}

export interface TimeLogMoveDestinationContext {
  task_id: string;
  project_id: string;
  team_id: string;
  task_name: string;
  project_name: string;
  location_label: string;
}

export type TimeLogMoveDestinationResult =
  | { ok: true; destination: TimeLogMoveDestinationContext }
  | { ok: false; status: 403 | 404; message: string };

export const resolveTaskWorkLogManageAccess = async (
  workLogId: string,
  user: IPassportSession | undefined
): Promise<TaskWorkLogManageContext | null> => {
  if (!workLogId || !user?.id) return null;

  try {
    const result = await db.query(
      `
        SELECT
          twl.id,
          twl.task_id,
          twl.user_id,
          t.project_id,
          p.team_id
        FROM task_work_log twl
        INNER JOIN tasks t ON t.id = twl.task_id
        INNER JOIN projects p ON p.id = t.project_id
        WHERE twl.id = $1::UUID
        LIMIT 1;
      `,
      [workLogId]
    );

    const row = result.rows[0];
    if (!row) return null;

    if (user.team_id && row.team_id && user.team_id !== row.team_id) {
      return {
        id: row.id,
        task_id: row.task_id,
        user_id: row.user_id,
        project_id: row.project_id,
        team_id: row.team_id,
        canManage: false,
      };
    }

    if (row.user_id === user.id || hasTeamAdminPrivileges(user)) {
      return {
        id: row.id,
        task_id: row.task_id,
        user_id: row.user_id,
        project_id: row.project_id,
        team_id: row.team_id,
        canManage: true,
      };
    }

    const access = await getProjectAccess(user, row.project_id);
    return {
      id: row.id,
      task_id: row.task_id,
      user_id: row.user_id,
      project_id: row.project_id,
      team_id: row.team_id,
      canManage: Boolean(access.isProjectManager),
    };
  } catch (error) {
    log_error(error);
    return null;
  }
};

/**
 * Authorize moving a time log onto `destinationTaskId`.
 * Enforces: task exists, not archived, same team as the source log / caller,
 * VIEW_PROJECT on the destination project, and canUserEditTask on the destination.
 *
 * When called while holding an open transaction (e.g. after FOR UPDATE on the
 * work-log row), pass that same `client` so permission lookups reuse it instead
 * of acquiring a second pool connection (pool exhaustion / deadlock risk).
 */
export const resolveTimeLogMoveDestinationAccess = async (params: {
  destinationTaskId: string;
  sourceTeamId: string | null | undefined;
  user: IPassportSession;
  client?: PoolClient;
}): Promise<TimeLogMoveDestinationResult> => {
  const { destinationTaskId, sourceTeamId, user, client } = params;
  const query = client ? client.query.bind(client) : db.query.bind(db);

  if (!destinationTaskId || !user?.id) {
    return {
      ok: false,
      status: 403,
      message: "You do not have permission to move this time log to that task.",
    };
  }

  try {
    const result = await query(
      `
        SELECT
          t.id AS task_id,
          t.name AS task_name,
          t.archived,
          t.project_id,
          p.name AS project_name,
          p.team_id
        FROM tasks t
        INNER JOIN projects p ON p.id = t.project_id
        WHERE t.id = $1::UUID
        LIMIT 1;
      `,
      [destinationTaskId]
    );

    const row = result.rows[0] as
      | {
          task_id: string;
          task_name: string;
          archived: boolean;
          project_id: string;
          project_name: string;
          team_id: string;
        }
      | undefined;

    if (!row) {
      return {
        ok: false,
        status: 404,
        message: "Destination task was not found.",
      };
    }

    if (row.archived) {
      return {
        ok: false,
        status: 403,
        message: "You cannot move a time log to an archived task.",
      };
    }

    // Team boundary: destination must match the source log's team and the caller's active team.
    if (
      (sourceTeamId && row.team_id !== sourceTeamId) ||
      (user.team_id && row.team_id !== user.team_id)
    ) {
      return {
        ok: false,
        status: 403,
        message: "You do not have permission to move this time log to that task.",
      };
    }

    const viewPermission = await checkProjectRolePermission(
      user.id,
      row.project_id,
      PROJECT_ROLE_PERMISSIONS.VIEW_PROJECT,
      client
    );
    if (!viewPermission.allowed) {
      return {
        ok: false,
        status: 403,
        message: "You do not have permission to move this time log to that task.",
      };
    }

    const mayEdit = await canUserEditTask(user.id, row.task_id, user, client);
    if (!mayEdit) {
      return {
        ok: false,
        status: 403,
        message: "You do not have permission to move this time log to that task.",
      };
    }

    return {
      ok: true,
      destination: {
        task_id: row.task_id,
        project_id: row.project_id,
        team_id: row.team_id,
        task_name: row.task_name,
        project_name: row.project_name,
        location_label: `${row.project_name} / ${row.task_name}`,
      },
    };
  } catch (error) {
    log_error(error);
    return {
      ok: false,
      status: 403,
      message: "You do not have permission to move this time log to that task.",
    };
  }
};
