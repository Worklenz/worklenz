import { NextFunction } from "express";

import db from "../config/db";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import { decideAccountOwnerAccess } from "../services/client-portal-v2/staff-access";
import { getEffectiveTeamRole, TEAM_ROLE_NAMES } from "../shared/team-permissions";
import { log_error } from "../shared/utils";
import teamOwnerOrAdminValidator from "./validators/team-owner-or-admin-validator";

export const isSessionOwnerOrAdmin = (req: IWorkLenzRequest): boolean => {
  const role = getEffectiveTeamRole(req.user);
  return Boolean(req.user) && (role === TEAM_ROLE_NAMES.OWNER || role === TEAM_ROLE_NAMES.ADMIN);
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * A project can move to another client while a request is being handled, and the answer would then hold the next
 * client's data. So an account owner's answer goes out only if they would still be let in after it was read.
 * Answers without data (a delete, an error) go out as they are.
 */
function checkAgainBeforeAnswering(res: IWorkLenzResponse, stillAllowed: () => Promise<boolean>): void {
  const send = res.json.bind(res);
  const checkThenSend = async (answer: any): Promise<void> => {
    try {
      if (await stillAllowed()) {
        send(answer);
        return;
      }
      res.status(404);
      send(
        new ServerResponse(
          false,
          { code: "NOT_FOUND" },
          "This no longer belongs to one of your clients. A change you just made may have been saved before it moved."
        )
      );
    } catch (error) {
      log_error(error);
      res.status(500);
      send(new ServerResponse(false, null, "Could not check your access. Please try again."));
    }
  };
  res.json = (answer?: any) => {
    if (res.statusCode >= 400 || answer?.body === null || answer?.body === undefined) return send(answer);
    void checkThenSend(answer);
    return res;
  };
}

/**
 * Gate of the Client Portal admin API (mounted at /portal). Owners and Admins pass. A client's account
 * owner passes for their own clients, and `req.portalClientIds` then tells the list handlers which ones.
 * Ownership is read from the database on every request, so losing a client takes effect at once.
 */
export default async function clientPortalStaffAccess(
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  next: NextFunction
): Promise<IWorkLenzResponse | void> {
  const userId = req.user?.id;
  const teamId = req.user?.team_id;
  if (!userId || !teamId || isSessionOwnerOrAdmin(req)) return teamOwnerOrAdminValidator(req, res, next);

  try {
    const request = { method: req.method, path: req.path, query: asRecord(req.query), body: asRecord(req.body) };
    const decide = () => decideAccountOwnerAccess(db, teamId, userId, request);
    const decision = await decide();
    switch (decision.kind) {
      case "allowed":
        req.portalClientIds = decision.clientIds;
        checkAgainBeforeAnswering(res, async () => (await decide()).kind === "allowed");
        return next();
      case "not_found":
        return res.status(404).send(new ServerResponse(false, { code: "NOT_FOUND" }, "Not found"));
      case "admin_only":
        return res
          .status(403)
          .send(new ServerResponse(false, { code: "ADMIN_ONLY" }, "Only a workspace owner or admin can do this"));
      default:
        return teamOwnerOrAdminValidator(req, res, next);
    }
  } catch (error) {
    log_error(error);
    return res.status(500).send(new ServerResponse(false, null, "Could not check your access. Please try again."));
  }
}
