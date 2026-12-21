import { PoolClient } from "pg";

import { IPassportSession } from "../../interfaces/passport-session";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { isTeamLeadFromSession } from "../../shared/team-permissions";

/** A page tree is either one project's pages, or the team's pages that have no project. */
export interface DocumentScope {
  teamId: string;
  projectId: string | null;
}

/** Owners, admins and members use team docs. Guests are denied, including guest team leads. */
export const canUseTeamDocs = (user: IPassportSession | undefined): boolean =>
  !!user?.id && !!user.team_id && (!user.is_guest || !!user.owner || !!user.is_admin);

/**
 * SQL boolean for a `team_members` row aliased `tm`: the member can open team docs.
 * Mirrors canUseTeamDocs, so guests are never offered or notified about a team page.
 */
export const TEAM_DOCS_MEMBER_SQL = `(
  COALESCE(tm.is_guest, FALSE) = FALSE
  OR EXISTS (
    SELECT 1 FROM roles r_docs
    WHERE r_docs.id = tm.role_id AND (r_docs.owner = TRUE OR r_docs.admin_role = TRUE)
  )
)`;

export const seesAllProjects = (user: IPassportSession | undefined): boolean =>
  !!user?.owner || !!user?.is_admin || isTeamLeadFromSession(user);

/**
 * Sharing a page publicly or moving it to another audience is limited to the page's
 * author and to the people who manage the team. Page access is checked separately.
 */
export const canManageDocument = (
  user: IPassportSession | undefined,
  createdBy: string | null | undefined
): boolean => !!user?.id && (seesAllProjects(user) || createdBy === user.id);

export const requestScope = (req: IWorkLenzRequest, projectId: unknown): DocumentScope => ({
  teamId: req.user?.team_id as string,
  projectId: req.standaloneDocs ? null : String(projectId || ""),
});

export const rowScope = (
  row: { project_id: string | null; team_id?: string | null },
  req: IWorkLenzRequest
): DocumentScope => ({
  teamId: (row.team_id || req.user?.team_id) as string,
  projectId: row.project_id,
});

/** True when the row is still in the scope the route middleware authorized. */
export const isAuthorizedScope = (
  req: IWorkLenzRequest,
  row: { project_id: string | null; team_id?: string | null }
): boolean => {
  if (req.standaloneDocs) return !row.project_id && row.team_id === req.user?.team_id;
  const authorized = req.query?.project_id;
  return !authorized || row.project_id === authorized;
};

export const scopeClause = (scope: DocumentScope, index: number, alias = "") => {
  const prefix = alias ? `${alias}.` : "";
  return scope.projectId === null
    ? { sql: `${prefix}project_id IS NULL AND ${prefix}team_id = $${index}`, value: scope.teamId }
    : { sql: `${prefix}project_id = $${index}`, value: scope.projectId };
};

/** Serializes changes to page trees (create, reorder, move, delete) within one team. */
export const lockDocumentTrees = async (client: PoolClient, teamId: string): Promise<void> => {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`documents:${teamId}`]);
};
