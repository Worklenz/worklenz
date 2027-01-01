import express, { NextFunction, Request, Response } from "express";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { log_error } from "../shared/utils";
import { publicApiAuth, requirePublicApiScope } from "./auth";
import {
  PublicApiError,
  publicApiRequestIdMiddleware,
  sendPublicApiError,
} from "./errors";
import { listClients } from "./handlers/clients";
import { createTaskComment } from "./handlers/comments";
import { listPriorities, listProjectTemplates } from "./handlers/lookups";
import { getMe } from "./handlers/me";
import { listMembers } from "./handlers/members";
import { createProject, listProjects, listProjectStatuses } from "./handlers/projects";
import { createTask, listTasks, updateTask } from "./handlers/tasks";
import { createTaskTimeLog, listTimeLogs } from "./handlers/time-logs";
import { publicApiIdempotency } from "./idempotency";

const asyncHandler =
  (fn: (req: IWorkLenzRequest, res: Response) => Promise<Response>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as IWorkLenzRequest, res)).catch(next);
  };

/**
 * Public API router mounted at /v1 before global CORS, session, and CSRF middleware.
 * Sends NO CORS headers and returns { error: { code, message, request_id } } on all errors.
 */
const publicApiRouter = express.Router();

publicApiRouter.use(publicApiRequestIdMiddleware);
publicApiRouter.use(publicApiAuth);

// Read endpoints
publicApiRouter.get("/me", requirePublicApiScope("read"), asyncHandler(getMe));
publicApiRouter.get("/projects", requirePublicApiScope("read"), asyncHandler(listProjects));
publicApiRouter.get("/projects/:id/statuses", requirePublicApiScope("read"), asyncHandler(listProjectStatuses));
publicApiRouter.get("/project-templates", requirePublicApiScope("read"), asyncHandler(listProjectTemplates));
publicApiRouter.get("/priorities", requirePublicApiScope("read"), asyncHandler(listPriorities));
publicApiRouter.get("/members", requirePublicApiScope("read"), asyncHandler(listMembers));
publicApiRouter.get("/clients", requirePublicApiScope("read"), asyncHandler(listClients));
publicApiRouter.get("/tasks", requirePublicApiScope("read"), asyncHandler(listTasks));
publicApiRouter.get("/time-logs", requirePublicApiScope("read"), asyncHandler(listTimeLogs));

// Write endpoints (all require "write" scope; POSTs use idempotency mounted after auth & scope)
publicApiRouter.post(
  "/projects",
  requirePublicApiScope("write"),
  publicApiIdempotency,
  asyncHandler(createProject)
);
publicApiRouter.post(
  "/tasks",
  requirePublicApiScope("write"),
  publicApiIdempotency,
  asyncHandler(createTask)
);
publicApiRouter.patch(
  "/tasks/:id",
  requirePublicApiScope("write"),
  asyncHandler(updateTask)
);
publicApiRouter.post(
  "/tasks/:id/comments",
  requirePublicApiScope("write"),
  publicApiIdempotency,
  asyncHandler(createTaskComment)
);
publicApiRouter.post(
  "/tasks/:id/time-logs",
  requirePublicApiScope("write"),
  publicApiIdempotency,
  asyncHandler(createTaskTimeLog)
);

// Unknown /v1 paths return a JSON 404 (no internal details, no CORS headers).
publicApiRouter.use((req: Request, res: Response) => {
  sendPublicApiError(req, res, 404, "not_found", "Endpoint not found.");
});

// Router-scoped error handler: guarantees /v1 error format without leaking internals.
publicApiRouter.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return;

  if (err instanceof PublicApiError) {
    sendPublicApiError(req, res, err.status, err.code, err.message, err.headers);
    return;
  }

  log_error(err);
  sendPublicApiError(req, res, 500, "internal_error", "Internal server error.");
});

export default publicApiRouter;
