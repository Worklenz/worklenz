import db from "../config/db";
import { log_error } from "../shared/utils";
import { DAILY_LIMITS_BY_TIER, RATE_LIMITS } from "./config";
import { IMcpAuth, McpScope } from "./types";

export type RateLimitResult = { allowed: true; release: () => void } | { allowed: false; retryAfterSeconds: number; message: string };

type Refusal = Extract<RateLimitResult, { allowed: false }>;

// $1 connection, $2 organization. Logged calls plus the ones admitted but not logged.
const COUNT_CALLS = `
  WITH usage AS (
    SELECT connection_id, scope, created_at, 1 AS calls
      FROM mcp_tool_calls
     WHERE organization_id = $2 AND created_at > NOW() - INTERVAL '1 day' AND result <> 'rate_limited'
    UNION ALL
    SELECT connection_id, scope, created_at, calls
      FROM mcp_rate_reservations
     WHERE organization_id = $2 AND created_at > NOW() - INTERVAL '1 day'
  ), recent AS (
    SELECT * FROM usage WHERE connection_id = $1 AND created_at > NOW() - INTERVAL '1 minute'
  )
  SELECT (SELECT COALESCE(SUM(calls), 0)::int FROM recent) AS per_minute,
         (SELECT COALESCE(SUM(calls), 0)::int FROM recent WHERE scope = 'write') AS writes_per_minute,
         (SELECT COALESCE(SUM(calls), 0)::int FROM usage) AS per_day,
         (SELECT CEIL(EXTRACT(EPOCH FROM (MIN(created_at) + INTERVAL '1 minute' - NOW())))::int FROM recent) AS minute_retry,
         (SELECT CEIL(EXTRACT(EPOCH FROM (MIN(created_at) + INTERVAL '1 minute' - NOW())))::int FROM recent WHERE scope = 'write') AS write_retry,
         (SELECT CEIL(EXTRACT(EPOCH FROM (MIN(created_at) + INTERVAL '1 day' - NOW())))::int FROM usage) AS day_retry`;

const releaseOnce = (reservationId: string) => {
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    void db.query(`DELETE FROM mcp_rate_reservations WHERE id = $1`, [reservationId]).catch(log_error);
  };
};

/**
 * Counts and reserves under a per-workspace database lock, so concurrent requests cannot take the
 * same slot, on this server or another. Call release() on an allowed result once the calls have
 * been logged; a reservation that is never released counts like a logged call, up to a day.
 */
export const checkRateLimit = async (auth: IMcpAuth, scope: McpScope, requested = 1): Promise<RateLimitResult> => {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('mcp_rate:' || $1::text))`, [auth.organizationId]);
    await client.query(
      `DELETE FROM mcp_rate_reservations WHERE organization_id = $1 AND created_at <= NOW() - INTERVAL '1 day'`,
      [auth.organizationId]
    );
    const counted = await client.query(COUNT_CALLS, [auth.connectionId, auth.organizationId]);
    const dailyLimit = auth.planTier ? DAILY_LIMITS_BY_TIER[auth.planTier] : RATE_LIMITS.perWorkspacePerDay;
    const refusal = findRefusal(counted.rows[0], scope, requested, dailyLimit);
    if (refusal) {
      await client.query("COMMIT");
      return refusal;
    }
    const reserved = await client.query(
      `INSERT INTO mcp_rate_reservations (organization_id, connection_id, scope, calls) VALUES ($1, $2, $3, $4) RETURNING id`,
      [auth.organizationId, auth.connectionId, scope, requested]
    );
    await client.query("COMMIT");
    return { allowed: true, release: releaseOnce(reserved.rows[0].id) };
  } catch (error) {
    await client.query("ROLLBACK").catch(log_error);
    throw error;
  } finally {
    client.release();
  }
};

interface IUsageRow {
  per_minute: number;
  writes_per_minute: number;
  per_day: number;
  minute_retry: number | null;
  write_retry: number | null;
  day_retry: number | null;
}

const findRefusal = (row: IUsageRow, scope: McpScope, requested: number, dailyLimit: number): Refusal | null => {
  const retry = (seconds: number | null) => Math.max(1, Number(seconds) || 1);

  if (row.per_day + requested > dailyLimit) {
    const upgradeHint = dailyLimit < RATE_LIMITS.perWorkspacePerDay
      ? " Upgrade your plan for a higher daily limit or try again later."
      : " Try again later.";
    return {
      allowed: false,
      retryAfterSeconds: retry(row.day_retry),
      message: `This workspace has reached its daily limit of ${dailyLimit} AI tool calls.${upgradeHint}`,
    };
  }
  if (row.per_minute + requested > RATE_LIMITS.perTokenPerMinute) {
    return { allowed: false, retryAfterSeconds: retry(row.minute_retry), message: "Too many requests. Wait a moment and try again." };
  }
  if (scope === "write" && row.writes_per_minute + requested > RATE_LIMITS.writesPerTokenPerMinute) {
    return { allowed: false, retryAfterSeconds: retry(row.write_retry), message: "Too many changes in a short time. Wait a moment and try again." };
  }
  return null;
};
