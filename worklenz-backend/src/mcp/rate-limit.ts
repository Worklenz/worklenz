import db from "../config/db";
import { RATE_LIMITS } from "./config";
import { IMcpAuth, McpScope } from "./types";

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number; message: string };

// Counts come from the tool-call log, so limits hold across server instances without extra infrastructure.
export const checkRateLimit = async (auth: IMcpAuth, scope: McpScope, requested = 1): Promise<RateLimitResult> => {
  const result = await db.query(
    `SELECT COUNT(*) FILTER (WHERE connection_id = $1 AND created_at > NOW() - INTERVAL '1 minute')::int AS per_minute,
            COUNT(*) FILTER (WHERE connection_id = $1 AND scope = 'write' AND created_at > NOW() - INTERVAL '1 minute')::int AS writes_per_minute,
            COUNT(*)::int AS per_day,
            CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE connection_id = $1 AND created_at > NOW() - INTERVAL '1 minute') + INTERVAL '1 minute' - NOW())))::int AS minute_retry,
            CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE scope = 'write' AND connection_id = $1 AND created_at > NOW() - INTERVAL '1 minute') + INTERVAL '1 minute' - NOW())))::int AS write_retry,
            CEIL(EXTRACT(EPOCH FROM (MIN(created_at) + INTERVAL '1 day' - NOW())))::int AS day_retry
       FROM mcp_tool_calls
      WHERE organization_id = $2 AND created_at > NOW() - INTERVAL '1 day' AND result <> 'rate_limited'`,
    [auth.connectionId, auth.organizationId]
  );
  const row = result.rows[0];
  const retry = (seconds: number | null) => Math.max(1, Number(seconds) || 1);

  if (row.per_day + requested > RATE_LIMITS.perWorkspacePerDay) {
    return { allowed: false, retryAfterSeconds: retry(row.day_retry), message: "This workspace has reached its daily limit for AI tool calls. Try again later." };
  }
  if (row.per_minute + requested > RATE_LIMITS.perTokenPerMinute) {
    return { allowed: false, retryAfterSeconds: retry(row.minute_retry), message: "Too many requests. Wait a moment and try again." };
  }
  if (scope === "write" && row.writes_per_minute + requested > RATE_LIMITS.writesPerTokenPerMinute) {
    return { allowed: false, retryAfterSeconds: retry(row.write_retry), message: "Too many changes in a short time. Wait a moment and try again." };
  }
  return { allowed: true };
};
