import { CronJob } from "cron";

import db from "../config/db";
import { checkDnsChallenge } from "../shared/domain-verification";
import { log_error } from "../shared/utils";

/**
 * Weekly re-check of DNS-verified domains. A domain whose challenge record has disappeared (record
 * removed, domain transferred or lapsed) goes back to PENDING so it stops offering the organization
 * to new signups. A failed lookup (resolver timeout or error) changes nothing until the record has gone
 * unconfirmed for MAX_UNCONFIRMED; after that the domain is no longer trusted either.
 *
 * Advisory-locked so only one server instance sweeps per tick.
 */
const TIME = process.env.DOMAIN_RECHECK_INTERVAL || "30 4 * * 0";
const ADVISORY_LOCK_ID = 900317;
const BATCH_SIZE = 200;
const MAX_UNCONFIRMED = "30 days";

const DEMOTE = `UPDATE organization_domains
   SET status = 'PENDING', last_checked_at = CURRENT_TIMESTAMP, verified_at = NULL,
       check_expires_at = CURRENT_TIMESTAMP + INTERVAL '7 days', updated_at = CURRENT_TIMESTAMP
   WHERE id = $1`;

/** Re-checks a batch of verified DNS domains; returns how many were demoted, or null if skipped. */
export async function runDomainRecheck(
  checkChallenge: typeof checkDnsChallenge = checkDnsChallenge,
): Promise<number | null> {
  // A session advisory lock lives on one connection, so lock and unlock on the same dedicated client.
  const lockClient = await db.pool.connect();
  let discardClient = false;
  let locked = false;
  let demoted = 0;
  try {
    const lock = await lockClient.query("SELECT pg_try_advisory_lock($1) AS acquired;", [ADVISORY_LOCK_ID]);
    locked = lock.rows[0]?.acquired === true;
    if (!locked) return null;

    const due = await db.query(
      `SELECT id, domain, verification_token
       FROM organization_domains
       WHERE status = 'VERIFIED'
         AND verification_method = 'DNS_TXT'
         AND (last_checked_at IS NULL OR last_checked_at < CURRENT_TIMESTAMP - INTERVAL '6 days')
       ORDER BY last_checked_at NULLS FIRST
       LIMIT ${BATCH_SIZE};`,
    );

    for (const row of due.rows) {
      let stillThere: boolean;
      try {
        stillThere = await checkChallenge(row.domain, row.verification_token);
      } catch (error) {
        log_error(error); // lookup failed: try again next sweep, unless it has been failing for too long
        const expired = await db.query(
          `${DEMOTE} AND status = 'VERIFIED'
             AND COALESCE(last_checked_at, verified_at) < CURRENT_TIMESTAMP - INTERVAL '${MAX_UNCONFIRMED}';`,
          [row.id],
        );
        demoted += expired.rowCount ?? 0;
        continue;
      }
      if (stillThere) {
        await db.query("UPDATE organization_domains SET last_checked_at = CURRENT_TIMESTAMP WHERE id = $1;", [row.id]);
      } else {
        await db.query(`${DEMOTE};`, [row.id]);
        demoted += 1;
      }
    }
    return demoted;
  } finally {
    try {
      if (locked) await lockClient.query("SELECT pg_advisory_unlock($1);", [ADVISORY_LOCK_ID]);
    } catch (error) {
      discardClient = true; // never return a connection that may still hold the lock
      log_error(error);
    } finally {
      lockClient.release(discardClient);
    }
  }
}

export function startDomainRecheckJob() {
  const job = new CronJob(
    TIME,
    () => {
      runDomainRecheck().catch(log_error);
    },
    () => undefined,
    false,
  );
  job.start();
}
