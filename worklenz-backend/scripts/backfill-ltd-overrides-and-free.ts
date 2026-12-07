import { randomUUID } from "crypto";
import db from "../src/config/db";

/**
 * Release 1 backfill script for:
 *  1) "LTD marked Free" orgs with >= 1 valid non-refunded code -> auto-repair to LIFE_TIME_DEAL.
 *  2) Overridden orgs with < 5 valid non-refunded codes:
 *     - override_origin = 'appsumo_codes' -> auto-repair (clear overrides).
 *     - override_origin IS NULL -> quarantine for manual review: an untagged override may be
 *       a manual grant, so it is never cleared automatically.
 *     - override_origin = 'manual_grant' -> left alone.
 *
 * Usage:
 *   npx ts-node scripts/backfill-ltd-overrides-and-free.ts           # dry-run (default)
 *   npx ts-node scripts/backfill-ltd-overrides-and-free.ts --apply   # apply + snapshot
 */

interface OrgCandidate {
  user_id: string;
  license_type_id: number | null;
  license_key: string | null;
  subscription_status: string | null;
  trial_in_progress: boolean | null;
  storage: string | number | null;
  business_plan_override: boolean;
  team_member_limit_override: boolean;
  override_origin: string | null;
  valid_codes: number;
  total_codes: number;
  valid_storage_sum: number;
}

export interface BackfillPlanItem {
  user_id: string;
  category: "ltd_marked_free" | "refunded_override" | "ambiguous_override";
  action: "auto_repair" | "manual_review";
  before: Record<string, unknown>;
  after: Record<string, unknown> | null;
}

export function classifyCandidate(row: OrgCandidate, ltdLicenseTypeId: number): BackfillPlanItem | null {
  const before = {
    license_type_id: row.license_type_id,
    license_key: row.license_key,
    subscription_status: row.subscription_status,
    trial_in_progress: row.trial_in_progress,
    storage: row.storage,
    business_plan_override: row.business_plan_override,
    team_member_limit_override: row.team_member_limit_override,
    override_origin: row.override_origin,
    valid_codes: row.valid_codes,
    total_codes: row.total_codes,
  };

  if (row.valid_codes >= 1 && (row.license_key === "FREE" || row.subscription_status === "free")) {
    const shouldHaveBusinessOverride = row.valid_codes >= 5;
    return {
      user_id: row.user_id,
      category: "ltd_marked_free",
      action: "auto_repair",
      before,
      after: {
        license_type_id: ltdLicenseTypeId,
        subscription_status: "life_time_deal",
        trial_in_progress: false,
        storage: row.valid_storage_sum,
        business_plan_override: shouldHaveBusinessOverride,
        team_member_limit_override: shouldHaveBusinessOverride,
        override_origin: shouldHaveBusinessOverride ? "appsumo_codes" : null,
      },
    };
  }

  if (row.business_plan_override && row.valid_codes < 5 && row.override_origin !== "manual_grant") {
    if (row.override_origin === "appsumo_codes") {
      return {
        user_id: row.user_id,
        category: "refunded_override",
        action: "auto_repair",
        before,
        after: {
          business_plan_override: false,
          team_member_limit_override: false,
          override_origin: null,
        },
      };
    }

    return {
      user_id: row.user_id,
      category: "ambiguous_override",
      action: "manual_review",
      before,
      after: null,
    };
  }

  return null;
}

async function run(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const runId = randomUUID();
  const client = await db.connect();

  try {
    const ltdTypeRes = await client.query<{ id: number }>(
      "SELECT id FROM sys_license_types WHERE key = 'LIFE_TIME_DEAL' LIMIT 1"
    );
    const ltdLicenseTypeId = ltdTypeRes.rows[0]?.id;
    if (!ltdLicenseTypeId) {
      throw new Error("Missing sys_license_types row for LIFE_TIME_DEAL");
    }

    const candidatesRes = await client.query<OrgCandidate>(`
      SELECT o.user_id,
             o.license_type_id,
             slt.key AS license_key,
             o.subscription_status,
             o.trial_in_progress,
             o.storage,
             o.business_plan_override,
             o.team_member_limit_override,
             o.override_origin,
             COALESCE(lcc.valid_codes, 0)::INT AS valid_codes,
             COALESCE(lcc.total_codes, 0)::INT AS total_codes,
             COALESCE(lcc.valid_storage_sum, 0)::BIGINT AS valid_storage_sum
      FROM organizations o
      LEFT JOIN sys_license_types slt ON slt.id = o.license_type_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*) FILTER (WHERE is_redeemed IS TRUE AND is_refunded IS FALSE) AS valid_codes,
               COUNT(*) FILTER (WHERE is_redeemed IS TRUE) AS total_codes,
               COALESCE(SUM(storage_limit) FILTER (WHERE is_redeemed IS TRUE AND is_refunded IS FALSE), 0) AS valid_storage_sum
        FROM licensing_coupon_codes
        WHERE redeemed_by = o.user_id
      ) lcc ON TRUE
      WHERE (
        (COALESCE(lcc.valid_codes, 0) >= 1 AND (slt.key = 'FREE' OR o.subscription_status = 'free'))
        OR (o.business_plan_override IS TRUE AND COALESCE(lcc.valid_codes, 0) < 5 AND o.override_origin IS DISTINCT FROM 'manual_grant')
      )
      AND NOT EXISTS (
        SELECT 1 FROM licensing_user_subscriptions lus
        WHERE lus.user_id = o.user_id
          AND lus.active IS TRUE
          AND COALESCE(lus.status, '') IN ('active', 'trialing')
      );
    `);

    const plan = candidatesRes.rows
      .map(row => classifyCandidate(row, ltdLicenseTypeId))
      .filter((item): item is BackfillPlanItem => item !== null);

    console.info(JSON.stringify({ mode: apply ? "apply" : "dry-run", run_id: runId, count: plan.length, plan }, null, 2));

    if (!apply || plan.length === 0) {
      return;
    }

    await client.query("BEGIN");
    for (const item of plan) {
      await client.query(
        `INSERT INTO ltd_backfill_snapshots (run_id, user_id, category, action, before_state, after_state)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
        [runId, item.user_id, item.category, item.action, JSON.stringify(item.before), item.after ? JSON.stringify(item.after) : null]
      );

      if (item.action === "auto_repair" && item.category === "ltd_marked_free" && item.after) {
        await client.query(
          `UPDATE organizations
           SET license_type_id            = $2,
               subscription_status        = $3,
               trial_in_progress          = $4,
               storage                    = $5,
               business_plan_override     = $6,
               team_member_limit_override = $7,
               override_origin            = $8
           WHERE user_id = $1`,
          [
            item.user_id,
            item.after.license_type_id,
            item.after.subscription_status,
            item.after.trial_in_progress,
            item.after.storage,
            item.after.business_plan_override,
            item.after.team_member_limit_override,
            item.after.override_origin,
          ]
        );
      } else if (item.action === "auto_repair" && item.category === "refunded_override") {
        await client.query(
          `UPDATE organizations
           SET business_plan_override     = FALSE,
               team_member_limit_override = FALSE,
               override_origin            = NULL
           WHERE user_id = $1`,
          [item.user_id]
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  run()
    .then(() => process.exit(0))
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}
