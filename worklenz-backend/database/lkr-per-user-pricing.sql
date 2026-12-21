-- Switches the DirectPay (LKR) tiers from flat monthly plans to per-user pricing.
-- Run manually once per environment AFTER the code that reads these columns is deployed.
-- Prices (LKR per user): Pro 600/month or 500/month billed yearly (6,000/year);
--                        Business 800/month or 750/month billed yearly (9,000/year).
-- annual_per_user_price is the price per user for the whole year.
-- Existing subscriptions keep their stored flat rate and user_limit; only new checkouts change.
-- To roll back, set monthly_per_user_price back to NULL: the tier reverts to its flat monthly_base_price.

BEGIN;

UPDATE licensing_custom_plan_pricing
   SET monthly_per_user_price = 600,
       annual_per_user_price  = 6000,
       max_users              = NULL   -- the landing page promises no member cap
 WHERE tier_name = 'pro' AND currency = 'LKR' AND is_active = TRUE;

UPDATE licensing_custom_plan_pricing
   SET monthly_per_user_price = 800,
       annual_per_user_price  = 9000,
       max_users              = NULL
 WHERE tier_name = 'business' AND currency = 'LKR' AND is_active = TRUE;

-- Expect 2 rows with both per-user prices set.
SELECT tier_name, monthly_per_user_price, annual_per_user_price, max_users
  FROM licensing_custom_plan_pricing
 WHERE currency = 'LKR' AND is_active = TRUE AND tier_name IN ('pro', 'business');

COMMIT;
