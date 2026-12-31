import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { isRestrictedInTeam } from "../../middlewares/read-only-member-middleware";
import { canUserEditTask } from "../../shared/assignee-task-scope";
import { isSelfHostedDeployment } from "../../shared/deployment-mode";
import { isTeamAdmin, isTeamOwner } from "../../shared/team-permissions";
import { PublicApiError } from "../errors";

/**
 * Blocks mutating /v1 writes when the key owner is marked read-only in the key's team.
 * Uses src/shared/team-permissions.ts so Team Leads (who may carry admin_role = TRUE)
 * are NOT mistakenly treated as exempt admins.
 */
export const assertWritableMember = async (
  user: IPassportSession,
  teamId: string
): Promise<void> => {
  if (isSelfHostedDeployment()) return;
  const userId = user.id;
  if (!userId) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }
  const owner = isTeamOwner(user);
  const admin = isTeamAdmin(user);
  if (owner || admin) return;

  const restricted = await isRestrictedInTeam(userId, teamId, owner, admin);
  if (restricted) {
    throw new PublicApiError(403, "forbidden", "Your access is read-only — ask your admin.");
  }
};

/**
 * With projects.restrict_tasks_to_assignee on, a member can see the parent of their own subtask
 * but not change it. The app's verifyTaskAccess refuses every write there, comments and time logs too.
 */
export const assertTaskEditable = async (user: IPassportSession, taskId: string): Promise<void> => {
  if (!(await canUserEditTask(user.id, taskId, user))) {
    throw new PublicApiError(
      403,
      "forbidden",
      "This task is read-only. You can view it for context but cannot edit it."
    );
  }
};

export interface IProjectArchiveState {
  id: string;
  team_id: string;
  archived: boolean;
}

export const getProjectArchiveState = async (
  projectId: string,
  teamId: string,
  userId: string
): Promise<IProjectArchiveState | null> => {
  const result = await db.query(
    `SELECT p.id,
            p.team_id,
            (COALESCE(p.archived_for_team, FALSE) = TRUE OR EXISTS (
              SELECT 1 FROM archived_projects ap WHERE ap.project_id = p.id AND ap.user_id = $3
            )) AS archived
       FROM projects p
      WHERE p.id = $1
        AND p.team_id = $2
      LIMIT 1`,
    [projectId, teamId, userId]
  );
  const row = result.rows[0] as IProjectArchiveState | undefined;
  return row ? { ...row, archived: Boolean(row.archived) } : null;
};

export interface ITaskWriteContext {
  id: string;
  project_id: string;
  team_id: string;
  name: string;
  description: string | null;
  status_id: string | null;
  priority_id: string | null;
  start_date: Date | string | null;
  end_date: Date | string | null;
  archived: boolean;
  project_archived: boolean;
}

export const getTaskWriteContext = async (
  taskId: string,
  teamId: string,
  userId: string
): Promise<ITaskWriteContext | null> => {
  const result = await db.query(
    `SELECT t.id,
            t.project_id,
            p.team_id,
            t.name,
            t.description,
            t.status_id,
            t.priority_id,
            t.start_date,
            t.end_date,
            COALESCE(t.archived, FALSE) AS archived,
            (COALESCE(p.archived_for_team, FALSE) = TRUE OR EXISTS (
              SELECT 1 FROM archived_projects ap WHERE ap.project_id = p.id AND ap.user_id = $3
            )) AS project_archived
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
      WHERE t.id = $1
        AND p.team_id = $2
      LIMIT 1`,
    [taskId, teamId, userId]
  );
  const row = result.rows[0] as ITaskWriteContext | undefined;
  if (!row) return null;
  return {
    ...row,
    archived: Boolean(row.archived),
    project_archived: Boolean(row.project_archived),
  };
};
