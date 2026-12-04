/**
 * Authorize and format cross-project move labels for task activity logs.
 * Callers must never persist project/task names into activity rows; store the
 * related task id and resolve here so readers without VIEW_PROJECT on that
 * project never receive the destination/source name.
 */

import db from "../config/db";
import { checkProjectRolePermission } from "./project-role-permissions";
import { PROJECT_ROLE_PERMISSIONS } from "./organization-permissions";
import { canUserAccessTaskDetail } from "./assignee-task-scope";
import { IPassportSession } from "../interfaces/passport-session";

const TASK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveAuthorizedMoveLocation(
  relatedTaskId: unknown,
  userId: string | undefined,
  session?: IPassportSession | null
): Promise<string | null> {
  if (!userId || relatedTaskId == null || relatedTaskId === "") return null;
  const taskId = String(relatedTaskId);
  // Legacy rows stored "Project / Task" plaintext — do not re-emit them.
  if (!TASK_ID_RE.test(taskId)) return null;

  const result = await db.query(
    `SELECT t.name AS task_name, p.name AS project_name, p.id AS project_id
     FROM tasks t
     JOIN projects p ON p.id = t.project_id
     WHERE t.id = $1
     LIMIT 1`,
    [taskId]
  );
  const row = result.rows[0] as
    | { task_name: string; project_name: string; project_id: string }
    | undefined;
  if (!row) return null;

  const viewPermission = await checkProjectRolePermission(
    userId,
    row.project_id,
    PROJECT_ROLE_PERMISSIONS.VIEW_PROJECT
  );
  if (!viewPermission.allowed) return null;

  const mayAccessTask = await canUserAccessTaskDetail(userId, taskId, session);
  if (!mayAccessTask) return null;

  return `${row.project_name} / ${row.task_name}`;
}
