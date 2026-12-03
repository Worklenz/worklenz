import db from "../config/db";
import { RATE_LIMITS } from "./config";
import { IMcpAuth, McpScope } from "./types";

export type RateLimitResult = { allowed: true; release: () => void } | { allowed: false; retryAfterSeconds: number; message: string };

// Counts come from the tool-call log, so limits hold across server instances without extra infrastructure.
const inFlight = new Map<string, number>();

const adjust = (key: string, delta: number) => {
  const next = (inFlight.get(key) ?? 0) + delta;
  if (next > 0) inFlight.set(key, next);
  else inFlight.delete(key);
};

/**
 * Holds capacity for calls that are admitted but not yet in the log, so concurrent requests cannot
 * all pass on the same count. Reservations are per server instance.
 */
const reserve = (auth: IMcpAuth, scope: McpScope, requested: number) => {
  const minuteKey = `minute:${auth.connectionId}`;
  const writeKey = `write:${auth.connectionId}`;
  const dayKey = `day:${auth.organizationId}`;
  const others = {
    minute: inFlight.get(minuteKey) ?? 0,
    writes: inFlight.get(writeKey) ?? 0,
    day: inFlight.get(dayKey) ?? 0,
  };
  const keys = scope === "write" ? [minuteKey, dayKey, writeKey] : [minuteKey, dayKey];
  keys.forEach((key) => adjust(key, requested));
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    keys.forEach((key) => adjust(key, -requested));
  };
  return { others, release };
};

/** Call release() on an allowed result once the calls have been written to the log. */
export const checkRateLimit = async (auth: IMcpAuth, scope: McpScope, requested = 1): Promise<RateLimitResult> => {
  const { others, release } = reserve(auth, scope, requested);
  try {
    const result = await countCalls(auth, scope, requested, others);
    if (!result.allowed) {
      release();
      return result;
    }
    return { allowed: true, release };
  } catch (error) {
    release();
    throw error;
  }
};

const countCalls = async (
  auth: IMcpAuth,
  scope: McpScope,
  requested: number,
  others: { minute: number; writes: number; day: number }
): Promise<{ allowed: true } | Extract<RateLimitResult, { allowed: false }>> => {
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

  if (row.per_day + others.day + requested > RATE_LIMITS.perWorkspacePerDay) {
    return { allowed: false, retryAfterSeconds: retry(row.day_retry), message: "This workspace has reached its daily limit for AI tool calls. Try again later." };
  }
  if (row.per_minute + others.minute + requested > RATE_LIMITS.perTokenPerMinute) {
    return { allowed: false, retryAfterSeconds: retry(row.minute_retry), message: "Too many requests. Wait a moment and try again." };
  }
  if (scope === "write" && row.writes_per_minute + others.writes + requested > RATE_LIMITS.writesPerTokenPerMinute) {
    return { allowed: false, retryAfterSeconds: retry(row.write_retry), message: "Too many changes in a short time. Wait a moment and try again." };
  }
  return { allowed: true };
};
