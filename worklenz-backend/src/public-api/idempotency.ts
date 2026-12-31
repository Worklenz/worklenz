import { createHash } from "crypto";
import { NextFunction, Request, Response } from "express";
import db from "../config/db";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { log_error } from "../shared/utils";
import {
  PUBLIC_API_IDEMPOTENCY_KEY_MAX_LENGTH,
  PUBLIC_API_IDEMPOTENCY_STALE_SECONDS,
  PUBLIC_API_IDEMPOTENCY_TTL_HOURS,
} from "./config";
import { PublicApiError, sendPublicApiError } from "./errors";

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

/** No /v1 body needs more than a few levels. Without a limit, a deep one overflows the stack. */
const MAX_BODY_DEPTH = 32;

const canonicalize = (value: unknown, depth = 0): unknown => {
  if (depth > MAX_BODY_DEPTH) {
    throw new PublicApiError(400, "invalid_request", "Request body is nested too deeply.");
  }
  if (Array.isArray(value)) return value.map((item) => canonicalize(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonicalize((value as Record<string, unknown>)[key], depth + 1)])
    );
  }
  return value;
};

/**
 * Call right after a write is committed. If building the response then fails, the claim is kept,
 * so a retry gets a 409 instead of repeating the work.
 */
export const markPublicApiCommitted = (res: Response): void => {
  res.locals.publicApiCommitted = true;
};

export const hashRequestBody = (body: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(canonicalize(body ?? null)))
    .digest("hex");

interface IIdempotencyRow {
  id: string;
  request_hash: string;
  status_code: number | null;
  response_body: unknown;
  is_stale: boolean;
}

/**
 * POST idempotency middleware for /v1 write endpoints (built & tested; not yet mounted on reads).
 *
 * - Reads `Idempotency-Key` header; if omitted, proceeds normally.
 * - Same key + same canonical body within 24h replays the first status code and JSON body.
 * - Same key + different body returns 409 conflict.
 * - Concurrent duplicates return 409 idempotency_in_progress so the handler executes once.
 * - 5xx responses delete the claim so transient failures can be retried, unless the write was
 *   already committed (markPublicApiCommitted).
 * - A dropped connection keeps the claim, so a retry replays the recorded response.
 */
export const publicApiIdempotency = async (req: Request, res: Response, next: NextFunction) => {
  if (req.method.toUpperCase() !== "POST") return next();

  const rawKey = req.headers["idempotency-key"];
  if (rawKey === undefined) return next();

  if (Array.isArray(rawKey) || typeof rawKey !== "string") {
    return sendPublicApiError(req, res, 400, "invalid_request", "Invalid Idempotency-Key header.");
  }

  const key = rawKey.trim();
  if (!key || key.length > PUBLIC_API_IDEMPOTENCY_KEY_MAX_LENGTH || CONTROL_CHARS_RE.test(key)) {
    return sendPublicApiError(req, res, 400, "invalid_request", "Invalid Idempotency-Key header.");
  }

  const auth = (req as IWorkLenzRequest).publicApiAuth;
  if (!auth) {
    return sendPublicApiError(req, res, 401, "unauthorized", "Authentication required.");
  }

  // The real path, not the route pattern: the same key on another task is another request.
  const endpoint = `${req.baseUrl || "/v1"}${req.path}`.toLowerCase().replace(/\/$/, "");

  try {
    const requestHash = hashRequestBody(req.body);

    // Purge an expired record for this exact slot so the key can be reused after 24h.
    await db.query(
      `DELETE FROM public_api_idempotency_keys
        WHERE team_id = $1
          AND user_id = $2
          AND method = 'POST'
          AND endpoint = $3
          AND idempotency_key = $4
          AND expires_at <= NOW()`,
      [auth.teamId, auth.userId, endpoint, key]
    );

    const inserted = await db.query(
      `INSERT INTO public_api_idempotency_keys
         (team_id, user_id, api_key_id, method, endpoint, idempotency_key, request_hash, expires_at)
       VALUES ($1, $2, $3, 'POST', $4, $5, $6, NOW() + ($7::int * INTERVAL '1 hour'))
       ON CONFLICT (team_id, user_id, method, endpoint, idempotency_key) DO NOTHING
       RETURNING id`,
      [auth.teamId, auth.userId, auth.apiKeyId, endpoint, key, requestHash, PUBLIC_API_IDEMPOTENCY_TTL_HOURS]
    );

    const claimedId = (inserted.rows[0] as { id?: string } | undefined)?.id;
    if (!claimedId) {
      const existing = await db.query(
        `SELECT id, request_hash, status_code, response_body,
                (created_at < NOW() - ($5::int * INTERVAL '1 second')) AS is_stale
           FROM public_api_idempotency_keys
          WHERE team_id = $1
            AND user_id = $2
            AND method = 'POST'
            AND endpoint = $3
            AND idempotency_key = $4`,
        [auth.teamId, auth.userId, endpoint, key, PUBLIC_API_IDEMPOTENCY_STALE_SECONDS]
      );

      const row = existing.rows[0] as IIdempotencyRow | undefined;
      if (!row) {
        return sendPublicApiError(
          req,
          res,
          409,
          "idempotency_in_progress",
          "The previous request with this Idempotency-Key did not complete. Please retry.",
          { "Retry-After": "1" }
        );
      }

      if (row.request_hash !== requestHash) {
        return sendPublicApiError(
          req,
          res,
          409,
          "conflict",
          "Idempotency-Key was already used with a different request body."
        );
      }

      if (row.status_code !== null && row.response_body !== null && row.response_body !== undefined) {
        if (typeof res.setHeader === "function") {
          res.setHeader("X-Idempotency-Replayed", "true");
        }
        return res.status(row.status_code).json(row.response_body);
      }

      if (row.is_stale) {
        return sendPublicApiError(
          req,
          res,
          409,
          "conflict",
          "The previous request with this Idempotency-Key did not record a response and may have succeeded. Verify state before retrying with a new key."
        );
      }

      return sendPublicApiError(
        req,
        res,
        409,
        "idempotency_in_progress",
        "A request with this Idempotency-Key is already in progress. Retry in a moment.",
        { "Retry-After": "1" }
      );
    }

    // Record the outcome before sending it. The client may already have disconnected (timeout), and
    // its retry must get this response instead of running the handler again. If the handler never
    // responds, the claim stays: the work may have been done, so a retry gets a 409.
    // Handlers behind this middleware must respond with res.json().
    const originalJson = res.json.bind(res);
    let recorded = false;
    res.json = ((body: unknown) => {
      if (recorded) return originalJson(body);
      recorded = true;
      const statusCode = res.statusCode;
      if (statusCode >= 500 && res.locals.publicApiCommitted) return originalJson(body);
      const saved =
        statusCode >= 500
          ? db.query(`DELETE FROM public_api_idempotency_keys WHERE id = $1`, [claimedId])
          : db.query(
              `UPDATE public_api_idempotency_keys
                  SET status_code = $2,
                      response_body = $3::jsonb
                WHERE id = $1`,
              [claimedId, statusCode, JSON.stringify(body)]
            );
      void saved
        .catch(log_error)
        .then(() => originalJson(body))
        .catch(next);
      return res;
    }) as Response["json"];

    return next();
  } catch (error) {
    if (error instanceof PublicApiError) {
      return sendPublicApiError(req, res, error.status, error.code, error.message);
    }
    log_error(error);
    return sendPublicApiError(req, res, 500, "internal_error", "Internal server error.");
  }
};
