import { CronJob } from "cron";
import { PoolClient } from "pg";

import db from "../config/db";
import { applyPlanDowngrade, IDowngradeResult, settleSeatReevaluation } from "../services/plan-downgrade-service";
import { emitOrgEntitlementsUpdated } from "../shared/entitlements/entitlements-events";
import { log_error } from "../shared/utils";
import { getActiveTeamMemberCount } from "../shared/paddle-utils";

const TIME = process.env.SEAT_RECONCILIATION_INTERVAL || "0 3 * * *";
const PENDING_DOWNGRADE_TIME = process.env.DOWNGRADE_RECONCILIATION_INTERVAL || "*/10 * * * *";
const ADVISORY_LOCK_ID = 900211;

export interface ISeatDrift {
  ownerId: string;
  quantity: number;
  members: number;
}

/**
 * Members above the purchased seats means the team is using seats it is not paying for
 * (a missed webhook, or members added while the subscription was out of sync). Fewer members than
 * seats is normal (seats are bought ahead), so only the first case is reported.
 */
export function findSeatDrift(owners: Array<{ ownerId: string; quantity: number; members: number }>): ISeatDrift[] {
  return owners.filter((owner) => owner.quantity > 0 && owner.members > owner.quantity);
}

/** One organization failing must not stop the rest. */
async function reconcileDowngrade(ownerId: string): Promise<IDowngradeResult | null> {
  try {
    return await applyPlanDowngrade(ownerId, "seat_reconciliation");
  } catch (error) {
    log_error(error);
    return null;
  }
}

/**
 * Paid upgrades and member removals do not all pass through this server, so organizations with
 * a pending downgrade are rechecked often to restore access soon after they are back within limits.
 */
export async function reconcilePendingDowngrades(): Promise<void> {
  try {
    // Retry evaluations that did not finish after an invitation was consumed.
    const requested = await db.query("SELECT owner_id FROM seat_reevaluation_requests");
    for (const { owner_id: ownerId } of requested.rows) {
      await settleSeatReevaluation(ownerId, "seat_reconciliation");
    }
  } catch (error) {
    log_error(error);
  }

  try {
    const pending = await db.query(
      "SELECT user_id FROM organizations WHERE downgrade_reason IS NOT NULL"
    );
    for (const { user_id: ownerId } of pending.rows) {
      const result = await reconcileDowngrade(ownerId);
      if (result && (!result.overLimit || result.membersChanged)) {
        await emitOrgEntitlementsUpdated(ownerId, "downgrade_cleared");
      }
    }
  } catch (error) {
    log_error(error);
  }
}

async function onReconcileTick(): Promise<void> {
  let lockClient: PoolClient | null = null;
  let locked = false;

  try {
    lockClient = await db.pool.connect();
    const lock = await lockClient.query("SELECT pg_try_advisory_lock($1) AS acquired;", [ADVISORY_LOCK_ID]);
    locked = lock.rows[0]?.acquired === true;
    if (!locked) return;

    const subscriptions = await lockClient.query(
      `SELECT user_id, quantity::INT AS quantity
         FROM licensing_user_subscriptions
        WHERE billing_provider = 'paddle_billing'
          AND active IS TRUE
          AND COALESCE(status, '') IN ('active', 'trialing', 'past_due')
          AND quantity > 0;`
    );

    const owners = [];
    for (const row of subscriptions.rows) {
      const counted = await getActiveTeamMemberCount(row.user_id);
      owners.push({ ownerId: row.user_id, quantity: row.quantity, members: counted?.user_count ?? 0 });
    }

    const drift = findSeatDrift(owners);
    for (const item of drift) {
      console.warn(
        `[seat-reconcile] owner ${item.ownerId} has ${item.members} active members but only ${item.quantity} paid seats`
      );
    }

    // Also reconcile LIFE_TIME_DEAL orgs and orgs with a pending downgrade.
    const downgradeCandidates = await lockClient.query<{ user_id: string }>(
      `SELECT DISTINCT o.user_id
         FROM organizations o
         LEFT JOIN sys_license_types slt ON slt.id = o.license_type_id
        WHERE slt.key = 'LIFE_TIME_DEAL'
           OR o.downgrade_reason IS NOT NULL;`
    );

    let downgradedOrgs = 0;
    for (const row of downgradeCandidates.rows) {
      const res = await reconcileDowngrade(row.user_id);
      if (res && res.restrictedCount > 0) {
        downgradedOrgs += 1;
      }
      if (res?.membersChanged) {
        await emitOrgEntitlementsUpdated(row.user_id, "seat_reconciliation");
      }
    }

    console.info(
      `[seat-reconcile] checked ${owners.length} subscriptions (${drift.length} over paid seats), ${downgradeCandidates.rows.length} LTD/pending orgs (${downgradedOrgs} restricted)`
    );
  } catch (error) {
    log_error(error);
  } finally {
    if (lockClient) {
      if (locked) {
        try {
          await lockClient.query("SELECT pg_advisory_unlock($1);", [ADVISORY_LOCK_ID]);
        } catch (error) {
          log_error(error);
        }
      }
      lockClient.release();
    }
  }
}

export function startSeatReconciliationJob(): void {
  new CronJob(TIME, () => void onReconcileTick(), null, true);
  new CronJob(PENDING_DOWNGRADE_TIME, () => void reconcilePendingDowngrades(), null, true);
}
