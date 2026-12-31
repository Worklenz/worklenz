import { NextFunction } from "express";

import db from "../config/db";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import { decideStaffAccess } from "../services/client-portal-v2/staff-access";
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
 * A project can move to another client, or a client to another account owner, while a request is being handled. The
 * answer would then hold data the caller may no longer see. So the answer to an account owner or project manager goes out only if they would
 * still be let in, for the same clients and project, after it was read. Answers without data (a delete, an error) go out as they are.
 *
 * A change is already saved by then. It is still answered as done, without its data: an error would make the caller
 * send it again.
 */
function checkAgainBeforeAnswering(res: IWorkLenzResponse, isRead: boolean, stillAllowed: () => Promise<boolean>): void {
  const sendJson = res.json.bind(res);
  const send = res.send.bind(res);
  // Express's own json() ends in send(), which must not check a second time.
  let released = false;
  const release = (answer: () => unknown): void => {
    released = true;
    answer();
  };
  const withhold = (status: number, code: string | null, message: string): void => {
    release(() => {
      if (!isRead) {
        sendJson(new ServerResponse(true, null, "Saved. Reload the page to see what you can still open."));
        return;
      }
      // Set for the file that is not sent after all.
      res.removeHeader("Content-Type");
      res.removeHeader("Content-Disposition");
      res.status(status);
      sendJson(new ServerResponse(false, code ? { code } : null, message));
    });
  };
  const checkThen = async (answer: () => unknown): Promise<void> => {
    let allowed: boolean;
    try {
      allowed = await stillAllowed();
    } catch (error) {
      log_error(error);
      withhold(500, null, "Could not check your access. Please try again.");
      return;
    }
    if (allowed) release(answer);
    else withhold(404, "NOT_FOUND", "This no longer belongs to one of your clients or projects.");
  };

  res.json = (answer?: any) => {
    const hasData = answer?.body !== null && answer?.body !== undefined;
    if (released || res.statusCode >= 400 || !hasData) release(() => sendJson(answer));
    else void checkThen(() => sendJson(answer));
    return res;
  };
  res.send = (answer?: any) => {
    if (released || res.statusCode >= 400) return send(answer);
    void checkThen(() => send(answer));
    return res;
  };
}

/**
 * Gate of the Client Portal admin API (mounted at /portal). Owners and Admins pass. A client's account
 * owner passes for their own clients, and `req.portalClientIds` then tells the list handlers which ones.
 * A project manager passes for the visibility switches of the projects they manage.
 * Both are read from the database on every request, so losing a client or a project takes effect at once.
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
    const decide = () => decideStaffAccess(db, teamId, userId, request);
    const decision = await decide();
    switch (decision.kind) {
      case "allowed":
        req.portalClientIds = decision.clientIds;
        req.portalManagedProjectId = decision.managedProjectId;
        checkAgainBeforeAnswering(res, req.method === "GET", async () => {
          const now = await decide();
          return (
            now.kind === "allowed" &&
            now.managedProjectId === decision.managedProjectId &&
            decision.clientIds.every(id => now.clientIds.includes(id))
          );
        });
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
