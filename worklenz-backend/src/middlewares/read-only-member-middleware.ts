import { NextFunction, Response } from "express";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { ServerResponse } from "../models/server-response";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const ALLOWLIST_PREFIXES = [
  "/auth",
  "/secure",
  "/admin-center/billing",
  "/plan-trial",
  "/notifications/read",
];

function isAllowlistedPath(req: IWorkLenzRequest): boolean {
  const candidatePath = (req.path || req.originalUrl || "").split("?")[0];
  const normalized = candidatePath.startsWith("/api/v1")
    ? candidatePath.slice("/api/v1".length) || "/"
    : candidatePath;

  return ALLOWLIST_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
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
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  if (isAllowlistedPath(req)) {
    next();
    return;
  }

  const user = req.user;
  if (user?.is_read_only === true && !user.owner && !user.is_admin) {
    res
      .status(403)
      .send(
        new ServerResponse(
          false,
          { error_code: "MEMBER_READ_ONLY" },
          "Your access is read-only — ask your admin."
        )
      );
    return;
  }

  next();
}
