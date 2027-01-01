import { randomUUID } from "crypto";
import { NextFunction, Request, Response } from "express";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { pathWithoutQuery } from "../shared/path-without-query";

export type PublicApiErrorCode =
  | "unauthorized"
  | "forbidden"
  | "guest_not_allowed"
  | "plan_required"
  | "insufficient_scope"
  | "not_found"
  | "method_not_allowed"
  | "invalid_request"
  | "invalid_json"
  | "conflict"
  | "idempotency_in_progress"
  | "rate_limited"
  | "internal_error";

export class PublicApiError extends Error {
  public readonly status: number;
  public readonly code: PublicApiErrorCode;
  public readonly headers?: Record<string, string>;

  constructor(
    status: number,
    code: PublicApiErrorCode,
    message: string,
    headers?: Record<string, string>
  ) {
    super(message);
    this.name = "PublicApiError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const isPublicApiPath = (url: string | undefined): boolean => {
  // Express matches the /v1 mount case-insensitively, so this does too.
  const path = pathWithoutQuery(url || "").toLowerCase();
  return path === "/v1" || path.startsWith("/v1/");
};

export const ensurePublicApiRequestId = (req: Request, res: Response): string => {
  const wReq = req as IWorkLenzRequest;
  if (wReq.publicApiRequestId) return wReq.publicApiRequestId;
  const id = `req_${randomUUID()}`;
  wReq.publicApiRequestId = id;
  if (typeof res.setHeader === "function" && !res.headersSent) {
    res.setHeader("X-Request-Id", id);
  }
  return id;
};

export const publicApiRequestIdMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  ensurePublicApiRequestId(req, res);
  next();
};

export const sendPublicApiError = (
  req: Request,
  res: Response,
  status: number,
  code: PublicApiErrorCode,
  message: string,
  headers?: Record<string, string>
): Response => {
  const requestId = ensurePublicApiRequestId(req, res);
  if (headers && typeof res.setHeader === "function" && !res.headersSent) {
    for (const [name, value] of Object.entries(headers)) {
      res.setHeader(name, value);
    }
  }
  return res.status(status).json({
    error: {
      code,
      message,
      request_id: requestId,
    },
  });
};
