import { NextFunction, Response } from "express";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { ServerResponse } from "../models/server-response";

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

function isRestrictedMember(req: IWorkLenzRequest): boolean {
  return req.user?.is_read_only === true && !req.user.owner && !req.user.is_admin;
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
