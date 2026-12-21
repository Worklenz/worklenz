import {NextFunction} from "express";

import {IWorkLenzRequest} from "../../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../../interfaces/worklenz-response";
import {ServerResponse} from "../../models/server-response";
import { getEffectiveTeamRole, TEAM_ROLE_NAMES } from "../../shared/team-permissions";

/**
 * Owner/admin guard for saved payment method routes. Unlike teamOwnerOrAdminValidator it answers 403,
 * so the client reports a permission error instead of treating the session as expired.
 */
export default function (req: IWorkLenzRequest, res: IWorkLenzResponse, next: NextFunction): IWorkLenzResponse | void {
  if (!req.user) {
    return res.status(401).send(new ServerResponse(false, null, "Authentication required"));
  }
  const role = getEffectiveTeamRole(req.user);
  if (role === TEAM_ROLE_NAMES.OWNER || role === TEAM_ROLE_NAMES.ADMIN) return next();
  return res.status(403).send(new ServerResponse(false, null, "You are not authorized to perform this action"));
}
