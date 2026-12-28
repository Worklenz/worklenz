import { NextFunction } from "express";

import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import { isOwnerOrAdminInOrg } from "../../services/timesheets/approvers.service";
import { log_error } from "../../shared/utils";

/** Organization Owner, or Owner/Admin by role name in any of its teams. Never by is_admin. */
export default async function timesheetAdminValidator(
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  next: NextFunction
): Promise<void> {
  try {
    const { id, organization_id: orgId } = req.user ?? {};
    if (id && orgId && (await isOwnerOrAdminInOrg(id, orgId))) return next();
    res.status(403).send(new ServerResponse(false, { code: "NOT_TIMESHEET_ADMIN" }, "Only an Owner or Admin can manage timesheet settings."));
  } catch (err) {
    log_error(err);
    res.status(500).send(new ServerResponse(false, null, "Something went wrong."));
  }
}
