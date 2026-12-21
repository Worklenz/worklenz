'use strict';

/**
 * Seats and billing period chosen at DirectPay (LKR) checkout, and how a subscription is priced
 * (flat or per user). All stay NULL for the legacy flat
 * plans, so existing sessions and subscribers are unaffected.
 *
 * The sessions table belongs to the licensing schema, so the change is skipped where it does not exist.
 */
exports.up = (pgm) => pgm.sql(`
  DO $$
  BEGIN
    IF to_regclass('licensing_directpay_sessions') IS NOT NULL THEN
      ALTER TABLE licensing_directpay_sessions
        ADD COLUMN IF NOT EXISTS seats INTEGER,
        ADD COLUMN IF NOT EXISTS billing_type TEXT;
    END IF;

    IF to_regclass('licensing_custom_subs') IS NOT NULL THEN
      ALTER TABLE licensing_custom_subs ADD COLUMN IF NOT EXISTS pricing_model TEXT;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'licensing_custom_subs_pricing_model_check') THEN
        ALTER TABLE licensing_custom_subs
          ADD CONSTRAINT licensing_custom_subs_pricing_model_check
          CHECK (pricing_model IS NULL OR pricing_model IN ('flat', 'per_user'));
      END IF;
    END IF;
  END $$;
`);

exports.down = () => {
  // Rolled back manually: the columns hold checkout records.
};
