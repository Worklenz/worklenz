import { CronJob } from "cron";
import { PoolClient } from "pg";

import db from "../config/db";
import { PUBLIC_API_USAGE_RETENTION_DAYS } from "../public-api/config";
import { log_error } from "../shared/utils";

/**
 * Periodic cleanup of expired Public API (/v1) rate-limit counters,
 * idempotency keys, and usage log rows past retention.
 * Advisory-locked so only one server instance runs a sweep per tick.
 */
const TIME = process.env.PUBLIC_API_CLEANUP_INTERVAL || "45 3 * * *";
const ADVISORY_LOCK_ID = 900215;

const log = (value: string) => console.log("public-api-cleanup-job:", value);

export interface IPublicApiCleanupResult {
  usageLogsDeleted: number;
  rateCountersDeleted: number;
  idempotencyKeysDeleted: number;
}

export async function runPublicApiCleanup(): Promise<IPublicApiCleanupResult | null> {
  let lockClient: PoolClient | null = null;
  let locked = false;

  try {
    lockClient = await db.pool.connect();
    const lock = await lockClient.query("SELECT pg_try_advisory_lock($1) AS acquired;", [ADVISORY_LOCK_ID]);
    locked = lock.rows[0]?.acquired === true;
    if (!locked) return null;

    const usageResult = await lockClient.query(
      `DELETE FROM public_api_usage_logs
        WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')`,
      [PUBLIC_API_USAGE_RETENTION_DAYS]
    );
    const rateResult = await lockClient.query(
      `DELETE FROM public_api_rate_counters
        WHERE expires_at < NOW()`
    );
    const idemResult = await lockClient.query(
      `DELETE FROM public_api_idempotency_keys
        WHERE expires_at < NOW()`
    );

    const summary: IPublicApiCleanupResult = {
      usageLogsDeleted: usageResult.rowCount ?? 0,
      rateCountersDeleted: rateResult.rowCount ?? 0,
      idempotencyKeysDeleted: idemResult.rowCount ?? 0,
    };

    if (summary.usageLogsDeleted || summary.rateCountersDeleted || summary.idempotencyKeysDeleted) {
      log(
        `Cleaned ${summary.usageLogsDeleted} usage log(s), ` +
        `${summary.rateCountersDeleted} rate counter(s), ` +
        `${summary.idempotencyKeysDeleted} idempotency key(s).`
      );
    }

    return summary;
  } catch (error) {
    log_error(error);
    return null;
  } finally {
    if (locked && lockClient) {
      try {
        await lockClient.query("SELECT pg_advisory_unlock($1);", [ADVISORY_LOCK_ID]);
      } catch (error) {
        log_error(error);
      }
    }
    lockClient?.release();
  }
}

export function startPublicApiCleanupJob() {
  log("(cron) Public API cleanup job ready.");
  const job = new CronJob(TIME, () => void runPublicApiCleanup(), null, true);
  job.start();
}
