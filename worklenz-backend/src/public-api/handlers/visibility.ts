import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import {
  buildMultiProjectAssigneeScopeClause,
  isAssigneeScopeSessionExempt,
} from "../../shared/assignee-task-scope";
import { getVisibleProjectIds } from "../../shared/project-role-permissions";
import { hasTeamAdminPrivileges } from "../../shared/team-permissions";

/**
 * Resolves whether the caller is an owner or admin in the key's team.
 * Uses src/shared/team-permissions.ts so Team Leads (who may have admin_role = TRUE
 * in new teams) are NOT treated as team admins.
 */
export const isTeamOwnerOrAdmin = (user: IPassportSession): boolean =>
  hasTeamAdminPrivileges(user);

/**
 * Returns the set of project IDs visible to `user` in `user.team_id`.
 * Combines permission-scheme VIEW_PROJECT visibility (getVisibleProjectIds)
 * with explicit project membership for non-owner / non-admin users.
 */
export const getAccessibleProjectIds = async (user: IPassportSession): Promise<string[]> => {
  const userId = user.id;
  const teamId = user.team_id;
  if (!userId || !teamId) return [];

  const schemeVisibleIds = await getVisibleProjectIds(userId, teamId);
  if (!schemeVisibleIds.length) return [];

  if (isTeamOwnerOrAdmin(user)) {
    return schemeVisibleIds;
  }

  const result = await db.query(
    `SELECT p.id
       FROM projects p
      WHERE p.team_id = $1
        AND p.id = ANY($2::UUID[])
        AND is_member_of_project(p.id, $3, $1)`,
    [teamId, schemeVisibleIds, userId]
  );

  return (result.rows as Array<{ id: string }>).map((row) => row.id);
};

/**
 * Checks whether a single project exists in the user's team and is visible to them.
 */
export const canViewProject = async (user: IPassportSession, projectId: string): Promise<boolean> => {
  const userId = user.id;
  const teamId = user.team_id;
  if (!userId || !teamId) return false;

  const accessibleIds = await getAccessibleProjectIds(user);
  return accessibleIds.includes(projectId);
};

/**
 * Checks whether a single task exists in a visible project of the user's team
 * and respects projects.restrict_tasks_to_assignee.
 */
export const canViewTask = async (user: IPassportSession, taskId: string): Promise<boolean> => {
  const userId = user.id;
  const teamId = user.team_id;
  if (!userId || !teamId) return false;

  const accessibleIds = await getAccessibleProjectIds(user);
  if (!accessibleIds.length) return false;

  const assigneeClause = buildMultiProjectAssigneeScopeClause(
    "t.id",
    2,
    isAssigneeScopeSessionExempt(user)
  );

  const result = await db.query(
    `SELECT 1
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
      WHERE t.id = $1
        AND p.team_id = $3
        AND p.id = ANY($4::UUID[])
        AND $2::UUID IS NOT NULL
        ${assigneeClause}
      LIMIT 1`,
    [taskId, userId, teamId, accessibleIds]
  );

  return (result.rows?.length ?? 0) > 0;
};
