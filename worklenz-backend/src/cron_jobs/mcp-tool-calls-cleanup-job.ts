import { CronJob } from "cron";
import { PoolClient } from "pg";

import db from "../config/db";
import { log_error } from "../shared/utils";

/**
 * Retention cleanup for MCP tool call logs (`mcp_tool_calls`) and orphaned
 * in-flight rate limit reservations (`mcp_rate_reservations`).
 *
 * Deletes expired `mcp_tool_calls` rows in bounded batches to avoid long locks
 * or excessive WAL spikes, and prunes orphaned `mcp_rate_reservations` older
 * than 2 days (active orgs already prune rows older than 1 day on check).
 *
 * Advisory-locked via `hashtext($1)` so only one server instance runs the sweep
 * per tick without colliding with integer advisory lock IDs.
 */
export const DEFAULT_CLEANUP_INTERVAL = "15 3 * * *";
export const DEFAULT_RETENTION_DAYS = 90;
export const DEFAULT_BATCH_SIZE = 5000;
export const MAX_BATCHES_PER_SWEEP = 100;
export const ADVISORY_LOCK_KEY = "worklenz-mcp-tool-calls-cleanup";

const log = (value: string) => console.log("mcp-tool-calls-cleanup-job:", value);

export const ACQUIRE_LOCK_SQL = "SELECT pg_try_advisory_lock(hashtext($1)) AS acquired;";
export const RELEASE_LOCK_SQL = "SELECT pg_advisory_unlock(hashtext($1));";

export const DELETE_EXPIRED_MCP_TOOL_CALLS_SQL = `
  WITH batch AS (
    SELECT id
    FROM mcp_tool_calls
    WHERE created_at < NOW() - make_interval(days => $1)
    LIMIT $2
  )
  DELETE FROM mcp_tool_calls
  USING batch
  WHERE mcp_tool_calls.id = batch.id;
`;

export const DELETE_STALE_RATE_RESERVATIONS_SQL =
  "DELETE FROM mcp_rate_reservations WHERE created_at <= NOW() - INTERVAL '2 days';";

export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return fallback;

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;

  return parsed;
}

export const getRetentionDays = (): number =>
  parsePositiveInt(process.env.MCP_TOOL_CALLS_RETENTION_DAYS, DEFAULT_RETENTION_DAYS);

export const getBatchSize = (): number =>
  parsePositiveInt(process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE, DEFAULT_BATCH_SIZE);

async function acquireAdvisoryLock(client: PoolClient): Promise<boolean> {
  const result = await client.query(ACQUIRE_LOCK_SQL, [ADVISORY_LOCK_KEY]);
  return result.rows[0]?.acquired === true;
}

async function releaseAdvisoryLock(client: PoolClient): Promise<void> {
  await client.query(RELEASE_LOCK_SQL, [ADVISORY_LOCK_KEY]);
}

/**
 * Runs one cleanup sweep.
 * Returns the number of deleted `mcp_tool_calls` rows, or null if skipped/failed.
 */
export async function runMcpToolCallsCleanup(): Promise<number | null> {
  let locked = false;
  let lockClient: PoolClient | null = null;

  try {
    lockClient = await db.pool.connect();
    locked = await acquireAdvisoryLock(lockClient);
    if (!locked) return null;

    const retentionDays = getRetentionDays();
    const batchSize = getBatchSize();

    let deletedToolCalls = 0;
    let reachedBatchCap = false;

    for (let batch = 0; batch < MAX_BATCHES_PER_SWEEP; batch += 1) {
      const result = await lockClient.query(DELETE_EXPIRED_MCP_TOOL_CALLS_SQL, [
        retentionDays,
        batchSize,
      ]);
      const batchDeleted = result.rowCount ?? 0;
      deletedToolCalls += batchDeleted;

      if (batchDeleted < batchSize) break;
      if (batch === MAX_BATCHES_PER_SWEEP - 1) reachedBatchCap = true;
    }

    const reservationsResult = await lockClient.query(DELETE_STALE_RATE_RESERVATIONS_SQL);
    const deletedReservations = reservationsResult.rowCount ?? 0;

    if (deletedToolCalls > 0) {
      log(
        `Deleted ${deletedToolCalls} mcp_tool_calls row${deletedToolCalls === 1 ? "" : "s"} older than ${retentionDays} day${retentionDays === 1 ? "" : "s"}${
          reachedBatchCap ? ` (hit ${MAX_BATCHES_PER_SWEEP}-batch cap; remaining rows will run next sweep)` : ""
        }.`
      );
    }

    if (deletedReservations > 0) {
      log(
        `Deleted ${deletedReservations} stale mcp_rate_reservations row${deletedReservations === 1 ? "" : "s"}.`
      );
    }

    return deletedToolCalls;
  } catch (error) {
    log_error(error);
    return null;
  } finally {
    if (locked && lockClient) {
      try {
        await releaseAdvisoryLock(lockClient);
      } catch (error) {
        log_error(error);
      }
    }
    lockClient?.release();
  }
}

export function startMcpToolCallsCleanupJob(): void {
  const schedule = process.env.MCP_TOOL_CALLS_CLEANUP_INTERVAL || DEFAULT_CLEANUP_INTERVAL;
  log("(cron) MCP tool calls cleanup job ready.");
  const job = new CronJob(schedule, () => void runMcpToolCallsCleanup(), null, true);
  job.start();
}
