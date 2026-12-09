"use strict";

// Keep the original signup trial and its analytics. The promotional allowance
// follows the organization even if its owner changes.
exports.up = pgm => pgm.sql(`
  ALTER TABLE licensing_plan_trials ADD COLUMN is_ltd_offer BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE licensing_plan_trials DROP CONSTRAINT licensing_plan_trials_user_id_plan_tier_id_key;
  CREATE UNIQUE INDEX plan_trials_regular_user_tier
    ON licensing_plan_trials(user_id, plan_tier_id) WHERE NOT is_ltd_offer;
  CREATE UNIQUE INDEX plan_trials_ltd_org
    ON licensing_plan_trials(organization_id) WHERE is_ltd_offer;

  CREATE FUNCTION business_trial_offer(p_owner uuid, p_org uuid)
  RETURNS TABLE(plan_tier_id uuid, display_name text, trial_duration_days integer,
                redeemed_codes_count integer, can_start_trial boolean)
  LANGUAGE sql STABLE AS $$
    SELECT tier.id, tier.display_name::text,
           CASE WHEN codes.n > 0 THEN 14 ELSE tier.trial_duration_days END,
           codes.n,
           tier.trial_enabled IS TRUE AND NOT org.business_plan_override
           AND COALESCE(lt.key, '') NOT IN ('ANNUAL_BUSINESS','SELF_HOSTED')
           AND codes.n < 5
           AND NOT EXISTS (
             SELECT 1 FROM licensing_user_subscriptions s
             JOIN licensing_pricing_plans pp ON pp.id = s.plan_id
             WHERE s.user_id = p_owner AND s.active IS TRUE
               AND COALESCE(s.status,'') NOT IN ('deleted','canceled','cancelled')
               AND (pp.plan_key IN ('business','business_appsumo_expansion','enterprise')
                    OR lower(pp.name) ~ '(business|enterprise)')
           )
           AND NOT EXISTS (
             SELECT 1 FROM licensing_plan_trials t
             WHERE t.organization_id = p_org
               AND ((t.is_active AND t.trial_end_date > now()) OR (codes.n > 0 AND t.is_ltd_offer))
           )
           AND (codes.n > 0 OR can_start_plan_trial(p_owner, tier.id))
    FROM organizations org
    LEFT JOIN sys_license_types lt ON lt.id = org.license_type_id
    CROSS JOIN licensing_plan_tiers tier
    CROSS JOIN LATERAL (
      SELECT count(*)::integer n FROM licensing_coupon_codes c
      WHERE c.redeemed_by = org.user_id AND c.is_redeemed IS TRUE AND c.is_refunded IS FALSE
    ) codes
    WHERE org.id = p_org AND org.user_id = p_owner AND tier.tier_name = 'BUSINESS_LARGE';
  $$;

  CREATE FUNCTION start_business_trial_offer(p_owner uuid, p_org uuid)
  RETURNS TABLE(trial_id uuid, trial_end_date timestamptz, plan_name text,
                trial_days integer, is_ltd_offer boolean)
  LANGUAGE plpgsql AS $$
  DECLARE offer record;
  BEGIN
    PERFORM 1 FROM organizations WHERE id = p_org AND user_id = p_owner FOR UPDATE;
    SELECT * INTO offer FROM business_trial_offer(p_owner, p_org);
    IF NOT FOUND OR offer.can_start_trial IS NOT TRUE THEN RETURN; END IF;
    RETURN QUERY
      INSERT INTO licensing_plan_trials AS t(user_id, organization_id, plan_tier_id, trial_end_date, is_ltd_offer)
      VALUES (p_owner, p_org, offer.plan_tier_id, now() + make_interval(days => offer.trial_duration_days), offer.redeemed_codes_count > 0)
      ON CONFLICT DO NOTHING
      RETURNING t.id, t.trial_end_date, offer.display_name, offer.trial_duration_days, t.is_ltd_offer;
  END;
  $$;
`);

exports.down = pgm => pgm.sql(`
  -- Restoring the old constraint after rollout would erase a customer's trial
  -- history. Roll back the app independently and retain the additive schema.
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM licensing_plan_trials WHERE is_ltd_offer) THEN
      RAISE EXCEPTION 'LTD trial history exists. Keep the migration installed while rolling back the app.';
    END IF;
  END $$;
  DROP FUNCTION start_business_trial_offer(uuid, uuid), business_trial_offer(uuid, uuid);
  DROP INDEX plan_trials_regular_user_tier, plan_trials_ltd_org;
  ALTER TABLE licensing_plan_trials DROP COLUMN is_ltd_offer,
    ADD UNIQUE(user_id, plan_tier_id);
`);
