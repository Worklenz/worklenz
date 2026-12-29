import { NextFunction } from "express";

import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import { resolveDiscussionScope } from "../../services/client-portal-v2/discussion-access";
import { isAccountOwnerOf } from "../../services/client-portal-v2/staff-access";
import { getProjectAccessForRequest } from "../../shared/project-access";
import { TEAM_ROLE_NAMES } from "../../shared/team-permissions";

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Read-only Client's team access for the project Members tab.
 * Owners/Admins/Team Leads/PMs and the client's account owner always; ordinary project members only when
 * projects.members_can_view_client_team is enabled.
 */
export async function canViewClientTeam(req: IWorkLenzRequest, projectId: string): Promise<boolean> {
  const teamId = req.user?.team_id;
  const userId = req.user?.id;
  if (!teamId || !userId) return false;

  const access = await getProjectAccessForRequest(req, projectId);
  const isPrivileged =
    access.isProjectMember &&
    (access.teamRole === TEAM_ROLE_NAMES.OWNER ||
      access.teamRole === TEAM_ROLE_NAMES.ADMIN ||
      access.teamRole === TEAM_ROLE_NAMES.TEAM_LEAD ||
      access.isProjectManager);
  if (isPrivileged) return true;

  if (access.isProjectMember) {
    const setting = await db.query(
      `
        SELECT members_can_view_client_team
        FROM projects
        WHERE id = $1::UUID
          AND team_id = $2::UUID
        LIMIT 1
      `,
      [projectId, teamId]
    );
    if (setting.rows[0]?.members_can_view_client_team) return true;
  }

  // The account owner, whether or not they are also an ordinary member of the project.
  return isAccountOwnerOf(db, await resolveDiscussionScope(db, teamId, userId), "project", projectId);
}

/**
 * Mounted ahead of the portal Owner/Admin guard so eligible members can call
 * GET /portal/v2/projects/:projectId/access without opening other admin routes.
 */
export default async function canViewClientTeamValidator(
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  next: NextFunction
): Promise<IWorkLenzResponse | void> {
  const projectId = req.params.projectId;
  if (typeof projectId !== "string" || !UUID_SHAPE.test(projectId)) {
    return res.status(400).send(new ServerResponse(false, null, "Invalid projectId"));
  }

  if (!req.user?.id || !req.user.team_id) {
    return res.status(401).send(new ServerResponse(false, null, "Authentication required"));
  }

  if (await canViewClientTeam(req, projectId)) return next();

  return res
    .status(403)
    .send(new ServerResponse(false, null, "You are not authorized to perform this action"));
}
