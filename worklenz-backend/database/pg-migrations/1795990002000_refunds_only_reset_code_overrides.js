"use strict";

/**
 * Refunds must never clear a Business override we cannot attribute to AppSumo codes.
 *
 * Before this migration, mark_bulk_refunds treated a NULL override_origin as a code-based
 * override whenever the owner had redeemed 5+ codes. Manual grants made in the license
 * manager were never tagged, so a refund could silently remove them.
 *
 * up:
 *  - Tags legacy NULL-origin overrides as 'appsumo_codes' only when the owner still holds
 *    5+ valid codes: their codes grant Business anyway, so the override is code-based.
 *  - Leaves every other NULL-origin override untouched; the backfill lists them for review.
 *  - Redefines mark_bulk_refunds to clear only overrides tagged 'appsumo_codes'.
 *
 * down: restores the previous mark_bulk_refunds. The origin tags are kept; they are
 * consistent with the restored function.
 */

exports.up = pgm => pgm.sql(`
UPDATE organizations o
SET override_origin = 'appsumo_codes'
WHERE o.business_plan_override IS TRUE
  AND o.override_origin IS NULL
  AND (
    SELECT COUNT(*)
    FROM licensing_coupon_codes lcc
    WHERE lcc.redeemed_by = o.user_id
      AND lcc.is_redeemed IS TRUE
      AND lcc.is_refunded IS FALSE
  ) >= 5;

CREATE OR REPLACE FUNCTION mark_bulk_refunds(coupon_data jsonb[]) RETURNS void
    LANGUAGE plpgsql
AS
$$
DECLARE
    data_record      JSONB;
    affected_owners  UUID[];
    owner_id         UUID;
    valid_code_count INT;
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

                        SELECT COUNT(*) FILTER (WHERE is_redeemed IS TRUE AND is_refunded IS FALSE)::INT
                        INTO valid_code_count
                        FROM licensing_coupon_codes
                        WHERE redeemed_by = owner_id;

                        -- Only overrides granted by code redemption are revoked; manual grants and
                        -- untagged legacy overrides are left for an admin to decide.
                        IF valid_code_count < 5 THEN
                            UPDATE organizations
                            SET business_plan_override     = FALSE,
                                team_member_limit_override = FALSE,
                                override_origin            = NULL
                            WHERE user_id = owner_id
                              AND business_plan_override IS TRUE
                              AND override_origin = 'appsumo_codes';
                        END IF;
                    END LOOP;
            END IF;
        END LOOP;
END;
$$;
`);

exports.down = pgm => pgm.sql(`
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
