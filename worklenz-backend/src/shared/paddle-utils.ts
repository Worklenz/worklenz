import db from "../config/db";
import { log_error } from "./utils";
import { appSumoService } from "./private-extensions";

const APPSUMO_BUSINESS_UNLOCK_CODE_COUNT = 5;

export async function getTeamMemberCount(userId: string) {
  if (!userId) return;

  const q = `SELECT (COUNT(*)::INT) AS user_count,
       (SELECT SUM(team_members_limit)::INT FROM licensing_coupon_codes WHERE redeemed_by = $1 AND is_redeemed IS TRUE AND is_refunded IS FALSE) AS free_count,
       (SELECT email FROM users WHERE id = $1) AS email
        FROM (SELECT DISTINCT email
            FROM team_member_info_view tmiv
            WHERE tmiv.team_id IN
                    (SELECT id
                    FROM teams
                    WHERE teams.user_id = $1)) AS total`;
  const result = await db.query(q, [userId]);
  const [data] = result.rows;
  data.user_count = data.user_count - data.free_count;
  return data;
}

export async function getActiveTeamMemberCount(userId: string) {
  if (!userId) return;

  const q = `SELECT (COUNT(*)::INT) AS user_count,
                    (SELECT SUM(team_members_limit)::INT FROM licensing_coupon_codes WHERE redeemed_by = $1 AND is_redeemed IS TRUE AND is_refunded IS FALSE) AS free_count,
                    (SELECT email FROM users WHERE id = $1) AS email
              FROM (
                SELECT DISTINCT tmiv.email FROM team_member_info_view tmiv
                  JOIN teams t ON tmiv.team_id = t.id
                  JOIN team_members tm ON tmiv.team_member_id = tm.id
                WHERE t.user_id = $1 AND tm.active is true
                  AND NOT EXISTS(
                    -- Exclude members who are ONLY guests (only have GUEST access, no other access)
                    SELECT 1
                    FROM project_members pm_guest
                    WHERE pm_guest.team_member_id = tm.id
                      AND pm_guest.project_access_level_id = (
                          SELECT id FROM project_access_levels WHERE key = 'GUEST'
                      )
                      AND NOT EXISTS(
                          SELECT 1
                          FROM project_members pm_non_guest
                          WHERE pm_non_guest.team_member_id = tm.id
                            AND pm_non_guest.project_access_level_id != (
                                SELECT id FROM project_access_levels WHERE key = 'GUEST'
                            )
                      )
                  )
              ) AS total;`;
  const result = await db.query(q, [userId]);
  const [data] = result.rows;
  data.user_count = data.user_count - data.free_count;
  return data;
}

/**
 * Reference to hand to the license manager for a subscription action: the integer Paddle Classic
 * subscription id, or the Paddle Billing id (sub_...). Prefers the live subscription; falls back to
 * any row so behavior for accounts without one is unchanged.
 */
export async function getCurrentSubscriptionRef(ownerId: string): Promise<string | undefined> {
  if (!ownerId) return undefined;
  const live = await db.query(
    `SELECT COALESCE(subscription_id::TEXT, paddle_billing_subscription_id) AS subscription_ref
       FROM licensing_user_subscriptions
      WHERE user_id = $1 AND active IS TRUE AND COALESCE(status, '') <> 'deleted'
      ORDER BY NULLIF(next_bill_date, '')::DATE DESC NULLS LAST, event_time DESC NULLS LAST
      LIMIT 1;`,
    [ownerId]
  );
  if (live.rows[0]?.subscription_ref) return live.rows[0].subscription_ref;

  const any = await db.query(
    `SELECT COALESCE(subscription_id::TEXT, paddle_billing_subscription_id) AS subscription_ref
       FROM licensing_user_subscriptions WHERE user_id = $1 LIMIT 1;`,
    [ownerId]
  );
  return any.rows[0]?.subscription_ref ?? undefined;
}

export async function checkTeamSubscriptionStatus(team_id: string, connection: Pick<typeof db, "query"> = db) {
  try {
    const q = `SELECT trial_expire_date,
                      subscription_status,
                      subscription_id,
                      COALESCE(lus.subscription_id::TEXT, lus.paddle_billing_subscription_id) AS subscription_ref,
                      lus.billing_provider,
                      quantity::INT,
                      ud.business_plan_override,
                      ud.team_member_limit_override,
                      (SELECT key FROM sys_license_types WHERE id = ud.license_type_id) AS subscription_type,
                      (SELECT tier_name FROM licensing_plan_trials pt
                       JOIN licensing_plan_tiers lpt ON pt.plan_tier_id = lpt.id
                       WHERE pt.user_id = ud.user_id AND pt.is_active = true AND pt.trial_end_date > NOW()
                       LIMIT 1) AS active_plan_trial,
                      COALESCE(
                        (SELECT name FROM licensing_pricing_plans lpp
                         JOIN licensing_user_subscriptions lus2 ON lpp.id = lus2.plan_id
                         WHERE lus2.user_id = ud.user_id AND lus2.status IN ('active', 'trialing', 'past_due')
                         ORDER BY CASE WHEN lus2.status = 'trialing' THEN 1 WHEN lus2.status = 'active' THEN 2 ELSE 3 END
                         LIMIT 1),
                        (SELECT CASE
                           WHEN tier_name = 'BUSINESS_LARGE' THEN 'business'
                           WHEN tier_name = 'ENTERPRISE' THEN 'enterprise'
                           ELSE LOWER(tier_name)
                         END
                         FROM licensing_plan_trials pt
                         JOIN licensing_plan_tiers lpt ON pt.plan_tier_id = lpt.id
                         WHERE pt.user_id = ud.user_id AND pt.is_active = true AND pt.trial_end_date > NOW()
                         LIMIT 1)
                      ) AS plan_name,
                      COALESCE(
                        (SELECT user_limit FROM licensing_pricing_plans lpp 
                         JOIN licensing_user_subscriptions lus2 ON lpp.id = lus2.plan_id 
                         WHERE lus2.user_id = ud.user_id AND lus2.status IN ('active', 'trialing', 'past_due')
                         ORDER BY CASE WHEN lus2.status = 'trialing' THEN 1 WHEN lus2.status = 'active' THEN 2 ELSE 3 END
                         LIMIT 1),
                        (SELECT max_users FROM licensing_plan_trials pt
                         JOIN licensing_plan_tiers lpt ON pt.plan_tier_id = lpt.id
                         WHERE pt.user_id = ud.user_id AND pt.is_active = true AND pt.trial_end_date > NOW()
                         LIMIT 1)
                      ) AS base_user_limit,
                      (SELECT EXISTS(SELECT id FROM licensing_custom_subs lcs WHERE lcs.user_id = ud.user_id)) AS is_custom,
                      -- Seats bought on a per-user DirectPay (LKR) plan; NULL for flat or no custom plan.
                      -- Read from the current subscription only: a flat plan that replaced a past-due
                      -- per-user one must not inherit the old seat limit.
                      (SELECT CASE WHEN lcs.pricing_model = 'per_user' AND COALESCE(lcs.user_limit, 0) > 0
                                   THEN lcs.user_limit END
                         FROM licensing_custom_subs lcs
                        WHERE lcs.user_id = ud.user_id AND lcs.status IN ('active', 'past_due')
                        ORDER BY (lcs.status = 'active') DESC, lcs.created_at DESC NULLS LAST
                        LIMIT 1) AS custom_per_user_seats,
                      -- Seats being bought in a DirectPay checkout that is still being charged.
                      (SELECT MIN(h.seats) FROM licensing_seat_checkout_holds h
                        WHERE h.owner_id = ud.user_id AND h.expires_at > NOW()) AS pending_checkout_seats,
                      (SELECT EXISTS(SELECT id FROM licensing_credit_subs lcs WHERE lcs.user_id = ud.user_id)) AS is_credit,
                      ltd.redeemed_codes_count > 0 AS is_ltd,
                      ltd.ltd_users,
                      ltd.redeemed_codes_count,
                      (SELECT COUNT(DISTINCT tmiv.email)
                        FROM team_member_info_view tmiv
                        JOIN team_members tm ON tmiv.team_member_id = tm.id
                        WHERE tm.active = true
                          AND tmiv.team_id IN
                              (SELECT id
                              FROM teams
                              WHERE teams.user_id = ud.user_id)
                          AND NOT EXISTS(
                            -- Exclude members who are ONLY guests (only have GUEST access, no other access)
                            SELECT 1
                            FROM project_members pm_guest
                            WHERE pm_guest.team_member_id = tm.id
                              AND pm_guest.project_access_level_id = (
                                  SELECT id FROM project_access_levels WHERE key = 'GUEST'
                              )
                              AND NOT EXISTS(
                                  SELECT 1
                                  FROM project_members pm_non_guest
                                  WHERE pm_non_guest.team_member_id = tm.id
                                    AND pm_non_guest.project_access_level_id != (
                                        SELECT id FROM project_access_levels WHERE key = 'GUEST'
                                    )
                              )
                          )) AS current_count
                    FROM organizations ud
                CROSS JOIN LATERAL (SELECT COUNT(*)::INT AS redeemed_codes_count,
                                           SUM(team_members_limit) AS ltd_users
                                    FROM licensing_coupon_codes
                                    WHERE redeemed_by = ud.user_id
                                      AND is_redeemed IS TRUE AND is_refunded IS FALSE) ltd
                -- A user can have several subscription rows (e.g. a cancelled one and its replacement).
                -- Prefer the live row so quantity and ids describe the current subscription.
                LEFT JOIN LATERAL (SELECT *
                                   FROM licensing_user_subscriptions
                                   WHERE user_id = ud.user_id
                                   ORDER BY (active IS TRUE AND COALESCE(status, '') <> 'deleted') DESC,
                                            NULLIF(next_bill_date, '')::DATE DESC NULLS LAST,
                                            event_time DESC NULLS LAST
                                   LIMIT 1) lus ON TRUE
        WHERE ud.user_id = (SELECT user_id FROM teams WHERE id = $1);`;
    const result = await connection.query(q, [team_id]);
    const [data] = result.rows;

    // Keep the organization's own license key: a plan trial overrides subscription_type below.
    if (data) data.license_type_key = data.subscription_type;

    // Resolve effective subscription_type to account for active plan trials,
    // mirroring the logic in deserialize_user so server-side checks are consistent.
    if (data && data.active_plan_trial) {
      if (data.active_plan_trial === "BUSINESS_LARGE") {
        data.subscription_type = "BUSINESS_TRIAL";
      } else if (data.active_plan_trial === "ENTERPRISE") {
        data.subscription_type = "ENTERPRISE_TRIAL";
      } else {
        data.subscription_type = "PLAN_TRIAL";
      }
    }

    // AppSumo Business = 5+ redeemed codes; AppSumo Pro = fewer (mirrors deserialize_user).
    if (data && data.is_ltd) {
      const redeemed = Number(data.redeemed_codes_count ?? 0);
      data.appsumo_business_eligible =
        Number.isFinite(redeemed) && redeemed >= APPSUMO_BUSINESS_UNLOCK_CODE_COUNT;
      if (data.appsumo_business_eligible && !data.plan_name) {
        data.plan_name = "Business Plan";
      }
    }

    // If this is a business plan, check if AppSumo user gets special limit
    if (data && data.subscription_type === "PADDLE" && data.plan_name) {
      const appSumoLimit = appSumoService.getBusinessPlanUserLimit(
        data.subscription_type,
        data.plan_name,
        data.base_user_limit || 25
      );
      data.effective_user_limit = appSumoLimit;
    } else if (data && data.subscription_type === "ANNUAL_BUSINESS") {
      // ANNUAL_BUSINESS license type has business plan features with default business limit
      data.effective_user_limit = data.base_user_limit || 100; // Default business plan limit
    } else {
      data.effective_user_limit = data.base_user_limit || 25;
    }
    
    return data;
  } catch (error) {
    log_error(error);
    return;
  }
}

export async function getFreePlanSettings() {
  const q = `
    SELECT projects_limit, team_member_limit, free_tier_storage
    FROM licensing_settings;`;
  const result = await db.query(q);
  const [data] = result.rows;
  return data;
}

export async function getOwnerIdByTeam(teamId: string) {
  const owner_id_q = `SELECT user_id FROM teams WHERE id = $1;`;
  const result = await db.query(owner_id_q, [teamId]);
  const [data] = result.rows;

  return data?.user_id;
}

export async function getCurrentProjectsCount(owner_id: string) {
  const projects_counts_q = `SELECT COUNT(*)
    FROM projects
    WHERE team_id IN (SELECT id FROM teams WHERE owner_id = $1)
      AND COALESCE(archived_for_team, FALSE) = FALSE;`;
  const result = await db.query(projects_counts_q, [owner_id]);
  const [data] = result.rows;

  return data?.count;
}

export async function getUsedStorage(owner_id: string) {
  // Used to enforce limits, so pending uploads count: they reserve their size
  // until confirmed or removed by the cleanup job.
  const storage_q = `SELECT (COALESCE(SUM(size), 0)) AS used_storage
    FROM task_attachments
    WHERE team_id IN (SELECT id FROM teams WHERE user_id = $1);`;
  const result = await db.query(storage_q, [owner_id]);
  const [data] = result.rows;

  return data?.used_storage;
}

export async function getActiveGuestCount(teamId: string): Promise<number> {
  if (!teamId) return 0;

  try {
    const q = `
      SELECT COUNT(DISTINCT tm.id) AS active_guests
      FROM team_members tm
      WHERE tm.team_id = $1::UUID
        AND tm.active = true
        AND tm.is_guest = true;
    `;
    const result = await db.query(q, [teamId]);
    return parseInt(result.rows[0]?.active_guests) || 0;
  } catch (error) {
    log_error(error);
    return 0;
  }
}

