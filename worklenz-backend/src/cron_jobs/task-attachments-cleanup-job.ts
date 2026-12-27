import { CronJob } from "cron";
import { PoolClient } from "pg";

import db from "../config/db";
import { log_error } from "../shared/utils";
import { deleteObject, getKey } from "../shared/storage";

// Run every 15 minutes by default. Overridable for testing.
const TIME = process.env.TASK_ATTACHMENTS_CLEANUP_INTERVAL || "*/15 * * * *";

// Pending presign records older than this are considered orphaned. Must be at
// least as long as the presigned URL validity (15 min) plus the confirm grace
// window (PRESIGN_EXPIRY_MS, 20 min in the controller) so we never delete a
// record a slow-but-legitimate upload is still working through.
const STALE_PENDING_MINUTES = 30;

// Cap how many orphans we touch per tick so a large backlog can't block the DB.
const MAX_CLEANUP_PER_TICK = 200;

// Advisory lock ID to prevent concurrent execution across instances.
const ADVISORY_LOCK_ID = 900201;

const log = (value: string) => console.log("task-attachments-cleanup-job:", value);

async function acquireAdvisoryLock(client: PoolClient): Promise<boolean> {
  const result = await client.query("SELECT pg_try_advisory_lock($1) AS acquired;", [
    ADVISORY_LOCK_ID,
  ]);
  return result.rows[0]?.acquired === true;
}

async function releaseAdvisoryLock(client: PoolClient): Promise<void> {
  await client.query("SELECT pg_advisory_unlock($1);", [ADVISORY_LOCK_ID]);
}

export async function runTaskAttachmentsCleanup(): Promise<number | null> {
  let locked = false;
  let lockClient: PoolClient | null = null;
  try {
    lockClient = await db.pool.connect();
    locked = await acquireAdvisoryLock(lockClient);
    if (!locked) return null; // Another instance is already running the cleanup.

    // Delete pending rows atomically before deleting their storage objects so a
    // concurrent confirm that flips a row to 'active' can never lose its object.
    const staleResult = await lockClient.query(
      `DELETE FROM task_attachments
       WHERE id IN (
         SELECT id
         FROM task_attachments
         WHERE status = 'pending'
           AND created_at < (NOW() - ($1 || ' minutes')::interval)
         ORDER BY created_at ASC
         LIMIT $2
       )
       AND status = 'pending'
       RETURNING id, team_id, project_id, type;`,
      [STALE_PENDING_MINUTES, MAX_CLEANUP_PER_TICK],
    );

    if (staleResult.rowCount) {
      for (const row of staleResult.rows) {
        // The object may or may not exist (the browser may have uploaded but
        // never confirmed). deleteObject is a no-op/log on a missing key.
        const storageKey = getKey(
          row.team_id,
          row.project_id,
          row.id,
          row.type,
        );
        void deleteObject(storageKey);
      }

      log(`Cleaned up ${staleResult.rowCount} orphaned pending upload record(s).`);
    }

    return staleResult.rowCount ?? 0;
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

export function startTaskAttachmentsCleanupJob() {
  log("(cron) Task attachments cleanup job ready.");
  const job = new CronJob(TIME, () => void runTaskAttachmentsCleanup(), null, true);
  job.start();
}
