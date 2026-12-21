'use strict';

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
-- Migration: Release 3 downgrade grace, read-only members, and trial lifecycle tracking
-- Date: 2026-11-29

ALTER TABLE team_members
  ADD COLUMN IF NOT EXISTS is_read_only BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS restricted_by_release TEXT,
  ADD COLUMN IF NOT EXISTS restricted_at TIMESTAMPTZ;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS downgrade_grace_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS downgrade_reason TEXT;

ALTER TABLE licensing_plan_trials
  ADD COLUMN IF NOT EXISTS sent_reminder_stages JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS trial_end_screen_seen_at TIMESTAMPTZ;

-- Keep the active definition (including in-place patches) so down() can restore it exactly.
DO $backup$
BEGIN
  IF to_regprocedure('deserialize_user_before_downgrade(uuid)') IS NULL THEN
    EXECUTE regexp_replace(
      pg_get_functiondef('deserialize_user(uuid)'::regprocedure),
      'deserialize_user\\(', 'deserialize_user_before_downgrade(');
  END IF;
END
$backup$;

CREATE OR REPLACE FUNCTION deserialize_user(_id uuid) RETURNS json
  LANGUAGE plpgsql
AS
$$
DECLARE
  _result JSON;
BEGIN
  WITH user_team_data AS (
    SELECT
      u.id,
      u.name,
      u.email,
      u.timezone_id AS timezone,
      u.avatar_url,
      u.user_no,
      u.socket_id,
      u.created_at AS joined_date,
      u.updated_at AS last_updated,
      u.setup_completed AS my_setup_completed,
      u.mobile_app_banner_dismissed,
      (is_null_or_empty(u.google_id) IS FALSE) AS is_google,
      COALESCE(u.active_team, (SELECT id FROM teams WHERE user_id = u.id LIMIT 1)) AS team_id,
      u.active_team,
      u.language
    FROM users u
    WHERE u.id = _id
  ),
  team_org_data AS (
    SELECT
      utd.*,
      t.name AS team_name,
      t.user_id AS owner_id,
      o.subscription_status,
      o.license_type_id,
      o.trial_expire_date,
      o.id AS organization_id,
      o.business_plan_override,
      o.team_member_limit_override,
      o.downgrade_grace_ends_at
    FROM user_team_data utd
    INNER JOIN teams t ON t.id = utd.team_id
    LEFT JOIN organizations o ON o.user_id = t.user_id
  ),
  appsumo_data AS (
    SELECT
      tod.owner_id,
      EXISTS(
        SELECT 1
        FROM licensing_coupon_codes lcc
        WHERE lcc.redeemed_by = tod.owner_id
          AND lcc.is_redeemed = TRUE
          AND lcc.is_refunded = FALSE
      ) AS is_ltd,
      (
        SELECT COUNT(*)::INT
        FROM licensing_coupon_codes lcc
        WHERE lcc.redeemed_by = tod.owner_id
          AND lcc.is_redeemed = TRUE
          AND lcc.is_refunded = FALSE
      ) AS redeemed_codes_count,
      (
        SELECT CASE
          WHEN (
            SELECT COUNT(*)::INT
            FROM licensing_coupon_codes lcc
            WHERE lcc.redeemed_by = tod.owner_id
              AND lcc.is_redeemed = TRUE
              AND lcc.is_refunded = FALSE
          ) >= 5 THEN TRUE
          ELSE FALSE
        END
      ) AS appsumo_business_eligible
    FROM team_org_data tod
  ),
  plan_trial_data AS (
    SELECT
      pt.id AS trial_id,
      pt.plan_tier_id,
      pt.trial_end_date AS plan_trial_end_date,
      pt.is_active,
      pt.trial_end_screen_seen_at,
      lpt.tier_name AS active_plan_trial,
      lpt.display_name AS trial_plan_display_name,
      GREATEST(0, EXTRACT(DAY FROM (pt.trial_end_date - NOW()))::INTEGER) AS trial_days_remaining
    FROM team_org_data tod
    LEFT JOIN licensing_plan_trials pt
      ON pt.user_id = tod.owner_id
      AND pt.organization_id = tod.organization_id
      AND pt.is_active = TRUE
      AND pt.trial_end_date > NOW()
    LEFT JOIN licensing_plan_tiers lpt ON lpt.id = pt.plan_tier_id
    ORDER BY pt.trial_end_date DESC
    LIMIT 1
  ),
  recent_expired_trial AS (
    SELECT
      pt.id AS trial_id,
      pt.trial_end_screen_seen_at
    FROM team_org_data tod
    JOIN licensing_plan_trials pt
      ON pt.user_id = tod.owner_id
      AND pt.organization_id = tod.organization_id
      AND pt.is_active = FALSE
      AND pt.trial_end_date <= NOW()
      -- Long-finished trials must not raise the end screen after a deploy.
      AND pt.trial_end_date > NOW() - INTERVAL '14 days'
      AND COALESCE(pt.converted_to_paid, FALSE) = FALSE
      AND pt.cancellation_reason IS NULL
    ORDER BY pt.trial_end_date DESC
    LIMIT 1
  ),
  notification_data AS (
    SELECT
      tod.*,
      ptd.active_plan_trial,
      ptd.plan_trial_end_date,
      ptd.trial_days_remaining,
      ptd.trial_plan_display_name,
      CASE
        WHEN ptd.active_plan_trial IS NULL THEN ret.trial_id
        ELSE NULL
      END AS last_expired_trial_id,
      COALESCE(
        ptd.trial_end_screen_seen_at,
        CASE WHEN ptd.active_plan_trial IS NULL THEN ret.trial_end_screen_seen_at ELSE NULL END
      ) AS trial_end_screen_seen_at,
      ad.redeemed_codes_count,
      (ad.is_ltd AND ad.appsumo_business_eligible) AS appsumo_business_eligible,
      ad.is_ltd,
      COALESCE(ns.email_notifications_enabled, TRUE) AS email_notifications_enabled
    FROM team_org_data tod
    LEFT JOIN plan_trial_data ptd ON TRUE
    LEFT JOIN recent_expired_trial ret ON TRUE
    LEFT JOIN appsumo_data ad ON TRUE
    LEFT JOIN notification_settings ns ON (ns.user_id = tod.id AND ns.team_id = tod.team_id)
  ),
  alerts_data AS (
    SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(alert_rec))), '[]'::JSON) AS alerts
    FROM (
      SELECT description, type
      FROM worklenz_alerts
      WHERE active IS TRUE
    ) alert_rec
  ),
  complete_user_data AS (
    SELECT
      nd.*,
      tz.name AS timezone_name,
      (SELECT r.name FROM roles r WHERE r.id = tm.role_id) AS role_name,
      CASE
        WHEN nd.active_plan_trial = 'BUSINESS_LARGE' THEN 'BUSINESS_TRIAL'
        WHEN nd.active_plan_trial = 'ENTERPRISE' THEN 'ENTERPRISE_TRIAL'
        WHEN nd.active_plan_trial IS NOT NULL THEN 'PLAN_TRIAL'
        ELSE slt.key
      END AS subscription_type,
      CASE
        WHEN nd.active_plan_trial = 'BUSINESS_LARGE' THEN 'business'
        WHEN nd.active_plan_trial = 'ENTERPRISE' THEN 'enterprise'
        WHEN (nd.appsumo_business_eligible = TRUE) THEN 'Business Plan'
        WHEN EXISTS(
          SELECT 1
          FROM licensing_custom_subs lcs
          WHERE lcs.user_id = nd.owner_id
            AND lcs.status IN ('active', 'pending')
        ) THEN (
          SELECT lpp.display_name
          FROM licensing_custom_subs lcs
          JOIN licensing_custom_plan_pricing lpp ON lpp.id = lcs.plan_tier_id
          WHERE lcs.user_id = nd.owner_id
            AND lcs.status IN ('active', 'pending')
          ORDER BY lcs.created_at DESC
          LIMIT 1
        )
        ELSE (
          SELECT name
          FROM licensing_pricing_plans lpp
          LEFT JOIN licensing_user_subscriptions lus ON ((lus.billing_provider = 'paddle_billing' AND lus.plan_id = lpp.id) OR (lus.billing_provider <> 'paddle_billing' AND lus.subscription_plan_id = lpp.paddle_id))
          WHERE lus.user_id = nd.owner_id AND lus.active IS TRUE
          LIMIT 1
        )
      END AS plan_name,
      CASE
        WHEN nd.active_plan_trial IS NULL AND nd.last_expired_trial_id IS NULL THEN NULL
        WHEN nd.appsumo_business_eligible = TRUE THEN 'Business Plan'
        WHEN EXISTS(
          SELECT 1
          FROM licensing_custom_subs lcs
          WHERE lcs.user_id = nd.owner_id
            AND lcs.status IN ('active', 'pending')
        ) THEN (
          SELECT lpp.display_name
          FROM licensing_custom_subs lcs
          JOIN licensing_custom_plan_pricing lpp ON lpp.id = lcs.plan_tier_id
          WHERE lcs.user_id = nd.owner_id
            AND lcs.status IN ('active', 'pending')
          ORDER BY lcs.created_at DESC
          LIMIT 1
        )
        WHEN EXISTS(
          SELECT 1
          FROM licensing_pricing_plans lpp
          LEFT JOIN licensing_user_subscriptions lus ON ((lus.billing_provider = 'paddle_billing' AND lus.plan_id = lpp.id) OR (lus.billing_provider <> 'paddle_billing' AND lus.subscription_plan_id = lpp.paddle_id))
          WHERE lus.user_id = nd.owner_id AND lus.active IS TRUE
        ) THEN (
          SELECT name
          FROM licensing_pricing_plans lpp
          LEFT JOIN licensing_user_subscriptions lus ON ((lus.billing_provider = 'paddle_billing' AND lus.plan_id = lpp.id) OR (lus.billing_provider <> 'paddle_billing' AND lus.subscription_plan_id = lpp.paddle_id))
          WHERE lus.user_id = nd.owner_id AND lus.active IS TRUE
          LIMIT 1
        )
        WHEN nd.is_ltd THEN 'AppSumo LTD'
        ELSE 'Free'
      END AS post_trial_plan_name,
      tm.id AS team_member_id,
      ad.alerts,
      nd.active_plan_trial,
      nd.plan_trial_end_date,
      nd.trial_days_remaining,
      nd.trial_plan_display_name,
      CASE WHEN nd.active_plan_trial IS NOT NULL THEN TRUE ELSE FALSE END AS is_plan_trial,
      CASE
        WHEN nd.subscription_status = 'trialing' THEN nd.trial_expire_date::DATE
        WHEN nd.active_plan_trial IS NOT NULL THEN nd.plan_trial_end_date::DATE
        WHEN EXISTS(
          SELECT 1
          FROM licensing_custom_subs
          WHERE user_id = nd.owner_id
            AND status IN ('active', 'pending')
        ) THEN (
          SELECT COALESCE(end_date, next_billing_date)
          FROM licensing_custom_subs
          WHERE user_id = nd.owner_id
            AND status IN ('active', 'pending')
          ORDER BY created_at DESC
          LIMIT 1
        )::DATE
        WHEN EXISTS(SELECT 1 FROM licensing_user_subscriptions WHERE user_id = nd.owner_id AND active IS TRUE)
          THEN (
            SELECT (next_bill_date)::DATE - INTERVAL '1 day'
            FROM licensing_user_subscriptions
            WHERE user_id = nd.owner_id AND active IS TRUE
            LIMIT 1
          )::DATE
        ELSE NULL
      END AS valid_till_date,
      CASE
        WHEN is_owner(nd.id, nd.active_team) THEN nd.my_setup_completed
        ELSE TRUE
      END AS setup_completed,
      is_owner(nd.id, nd.active_team) AS owner,
      is_admin(nd.id, nd.active_team) AS is_admin,
      (COALESCE(tm.is_guest, FALSE) = TRUE AND NOT is_owner(nd.id, nd.active_team) AND NOT is_admin(nd.id, nd.active_team)) AS is_guest,
      (COALESCE(tm.is_read_only, FALSE) = TRUE AND NOT is_owner(nd.id, nd.active_team) AND NOT is_admin(nd.id, nd.active_team)) AS is_read_only
    FROM notification_data nd
    CROSS JOIN alerts_data ad
    LEFT JOIN timezones tz ON tz.id = nd.timezone
    LEFT JOIN sys_license_types slt ON slt.id = nd.license_type_id
    LEFT JOIN team_members tm ON (tm.user_id = nd.id AND tm.team_id = nd.team_id AND tm.active IS TRUE)
  )
  SELECT ROW_TO_JSON(complete_user_data.*) INTO _result FROM complete_user_data;

  INSERT INTO notification_settings (user_id, team_id, email_notifications_enabled, popup_notifications_enabled, show_unread_items_count)
  SELECT
    _id,
    COALESCE((SELECT active_team FROM users WHERE id = _id),
             (SELECT id FROM teams WHERE user_id = _id LIMIT 1)),
    TRUE, TRUE, TRUE
  ON CONFLICT (user_id, team_id) DO NOTHING;

  RETURN _result;
END
$$;

COMMENT ON FUNCTION deserialize_user(uuid) IS 'Returns user session data including plan trial information, override flags, AppSumo LTD eligibility fields, LKR/DirectPay subscription details, post-trial plan resolution, is_guest, is_read_only, downgrade_grace_ends_at, and trial_end_screen_seen_at.';
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
-- The new deserialize_user reads the columns dropped below, so restore the previous one first.
DO $restore$
BEGIN
  EXECUTE regexp_replace(
    pg_get_functiondef('deserialize_user_before_downgrade(uuid)'::regprocedure),
    'deserialize_user_before_downgrade\\(', 'deserialize_user(');
END
$restore$;
DROP FUNCTION deserialize_user_before_downgrade(uuid);

ALTER TABLE team_members
  DROP COLUMN IF EXISTS restricted_at,
  DROP COLUMN IF EXISTS restricted_by_release,
  DROP COLUMN IF EXISTS is_read_only;

ALTER TABLE organizations
  DROP COLUMN IF EXISTS downgrade_reason,
  DROP COLUMN IF EXISTS downgrade_grace_ends_at;

ALTER TABLE licensing_plan_trials
  DROP COLUMN IF EXISTS trial_end_screen_seen_at,
  DROP COLUMN IF EXISTS sent_reminder_stages;
  `);
};
