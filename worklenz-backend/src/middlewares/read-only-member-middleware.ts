import { NextFunction, Response } from "express";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import { settlePendingSeatReevaluation } from "../services/plan-downgrade-service";
import { isSelfHostedDeployment } from "../shared/deployment-mode";
import { log_error } from "../shared/utils";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const ALLOWLIST_PREFIXES = [
  "/auth",
  "/secure",
  "/admin-center/billing",
  "/plan-trial",
  // A member's own notifications.
  "/notifications",
  // Leaving a restricted team for another one must stay possible.
  "/teams/activate",
];

function isAllowlistedPath(req: IWorkLenzRequest): boolean {
  const path = (req.path || req.originalUrl || "").split("?")[0];
  // The legacy /api/imports mount strips its prefix, so /auth there is not the login router.
  const candidatePath = req.baseUrl === "/api/imports" ? `/imports${path}` : path;
  const normalized = candidatePath.startsWith("/api/v1")
    ? candidatePath.slice("/api/v1".length) || "/"
    : candidatePath;

  // Changing your own password is not a workspace write.
  if (req.method.toUpperCase() === "POST" && normalized === "/change-password") return true;

  return ALLOWLIST_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

export function isMutatingRequest(req: IWorkLenzRequest): boolean {
  return MUTATING_METHODS.has((req.method || "").toUpperCase());
}

export function sendReadOnlyMemberResponse(res: Response): void {
  res
    .status(403)
    .send(
      new ServerResponse(
        false,
        { error_code: "MEMBER_READ_ONLY" },
        "Your access is read-only — ask your admin."
      )
    );
}

/**
 * Reads the member's current read-only state in a team from the database, finishing any pending
 * seat re-evaluation first. The session and any state read earlier in the request can predate an
 * evaluation run by this or a concurrent request. Owners and admins are never restricted.
 */
export async function isRestrictedInTeam(
  userId: string,
  teamId: string,
  isOwner: boolean,
  isAdmin: boolean
): Promise<boolean> {
  if (isOwner || isAdmin) return false;
  await settlePendingSeatReevaluation(teamId);
  const result = await db.query(
    "SELECT is_read_only FROM team_members WHERE user_id = $1 AND team_id = $2 AND active = TRUE LIMIT 1",
    [userId, teamId]
  );
  return result.rows[0]?.is_read_only === true;
}

function isRestrictedMember(req: IWorkLenzRequest): boolean {
  return req.user?.is_read_only === true && !req.user.owner && !req.user.is_admin;
}

/**
 * Replaces the session's read-only flag with the current one before a write is authorized: a
 * concurrent request may have consumed this member's invitation after the session was loaded.
 */
export async function refreshReadOnlyState(
  req: IWorkLenzRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const user = req.user;
  if (
    !isSelfHostedDeployment() && isMutatingRequest(req) && !isAllowlistedPath(req) &&
    user?.id && user.team_id && !user.owner && !user.is_admin
  ) {
    try {
      user.is_read_only = await isRestrictedInTeam(user.id, user.team_id, false, false);
    } catch (error) {
      log_error(error);
    }
  }
  next();
}

/** For routes that write although they use GET. */
export function requireWritableMember(req: IWorkLenzRequest, res: Response, next: NextFunction): void {
  if (isRestrictedMember(req)) {
    sendReadOnlyMemberResponse(res);
    return;
  }
  next();
}

/**
 * Blocks mutating API requests from team members marked as `is_read_only`
 * due to a plan downgrade overage, while preserving an allowlist of essential endpoints.
 */
export function blockReadOnlyMembers(
  req: IWorkLenzRequest,
  res: Response,
  next: NextFunction
): void {
  if (!isMutatingRequest(req) || isAllowlistedPath(req)) {
    next();
    return;
  }

  if (isRestrictedMember(req)) {
    sendReadOnlyMemberResponse(res);
    return;
  }

  next();
}
