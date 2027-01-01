import db from "../config/db";
import { log_error } from "../shared/utils";
import { IPublicApiAuth } from "./types";

export interface IUsageLogEntry {
  auth: IPublicApiAuth;
  method: string;
  /** Route pattern only (e.g. "/v1/projects/:id/statuses"), never query values or bodies. */
  endpoint: string;
  statusCode: number;
  durationMs: number;
  requestId: string;
}

/**
 * Records a single /v1 API call in public_api_usage_logs.
 * Best-effort and never throws; never stores bodies, headers, or query parameter values.
 */
export const recordPublicApiUsage = async (entry: IUsageLogEntry): Promise<void> => {
  try {
    await db.query(
      `INSERT INTO public_api_usage_logs
         (api_key_id, organization_id, team_id, user_id, method, endpoint, status_code, duration_ms, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        entry.auth.apiKeyId,
        entry.auth.organizationId,
        entry.auth.teamId,
        entry.auth.userId,
        entry.method.toUpperCase().slice(0, 10),
        entry.endpoint.slice(0, 200),
        entry.statusCode,
        Math.max(0, Math.round(entry.durationMs)),
        entry.requestId,
      ]
    );
  } catch (error) {
    log_error(error);
  }
};
