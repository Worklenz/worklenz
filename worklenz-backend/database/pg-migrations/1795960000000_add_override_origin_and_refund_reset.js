"use strict";

exports.up = pgm => pgm.sql(`
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS override_origin TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organizations_override_origin_check'
  ) THEN
    ALTER TABLE organizations
      ADD CONSTRAINT organizations_override_origin_check
      CHECK (override_origin IN ('appsumo_codes', 'manual_grant'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS ltd_backfill_snapshots (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  run_id UUID NOT NULL,
  user_id UUID NOT NULL,
  category TEXT NOT NULL,
  action TEXT NOT NULL,
  before_state JSONB NOT NULL,
  after_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ltd_backfill_snapshots_user_id
  ON ltd_backfill_snapshots (user_id);

CREATE OR REPLACE FUNCTION mark_bulk_refunds(coupon_data jsonb[]) RETURNS void
    LANGUAGE plpgsql
AS
$$
DECLARE
    data_record      JSONB;
    affected_owners  UUID[];
    owner_id         UUID;
    valid_code_count INT;
    total_code_count INT;
BEGIN
    FOREACH data_record IN ARRAY coupon_data
        LOOP
            UPDATE licensing_coupon_codes
            SET is_refunded = TRUE,
                reason      = TRIM(data_record ->> 'reason'),
                feedback    = TRIM(data_record ->> 'feedback'),
                refunded_at = (data_record ->> 'refund_date')::TIMESTAMPTZ
            WHERE coupon_code = (data_record ->> 'code')::TEXT;

            SELECT array_agg(DISTINCT redeemed_by)
            INTO affected_owners
            FROM licensing_coupon_codes
            WHERE coupon_code = (data_record ->> 'code')::TEXT
              AND redeemed_by IS NOT NULL;

            IF affected_owners IS NOT NULL THEN
                FOREACH owner_id IN ARRAY affected_owners
                    LOOP
                        -- Redemption locks this row too, so the count below includes a concurrent redemption.
                        PERFORM 1 FROM organizations WHERE user_id = owner_id FOR UPDATE;

                        SELECT COUNT(*) FILTER (WHERE is_redeemed IS TRUE AND is_refunded IS FALSE)::INT,
                               COUNT(*) FILTER (WHERE is_redeemed IS TRUE)::INT
                        INTO valid_code_count, total_code_count
                        FROM licensing_coupon_codes
                        WHERE redeemed_by = owner_id;

                        IF valid_code_count < 5 THEN
                            UPDATE organizations
                            SET business_plan_override     = FALSE,
                                team_member_limit_override = FALSE,
                                override_origin            = NULL
                            WHERE user_id = owner_id
                              AND business_plan_override IS TRUE
                              AND override_origin IS DISTINCT FROM 'manual_grant'
                              AND (override_origin = 'appsumo_codes' OR total_code_count >= 5);
                        END IF;
                    END LOOP;
            END IF;
        END LOOP;
END;
$$;
`);

exports.down = pgm => pgm.sql(`
DROP TABLE IF EXISTS ltd_backfill_snapshots;
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_override_origin_check;
ALTER TABLE organizations DROP COLUMN IF EXISTS override_origin;

CREATE OR REPLACE FUNCTION mark_bulk_refunds(coupon_data jsonb[]) RETURNS void
    LANGUAGE plpgsql
AS
$$
DECLARE
    data_record JSONB;
BEGIN
    FOREACH data_record IN ARRAY coupon_data
        LOOP
            UPDATE licensing_coupon_codes
            SET is_refunded = TRUE,
                reason      = TRIM(data_record ->> 'reason'),
                feedback    = TRIM(data_record ->> 'feedback'),
                refunded_at = (data_record ->> 'refund_date')::TIMESTAMPTZ
            WHERE coupon_code = (data_record ->> 'code')::TEXT;
        END LOOP;
END;
$$;
`);
