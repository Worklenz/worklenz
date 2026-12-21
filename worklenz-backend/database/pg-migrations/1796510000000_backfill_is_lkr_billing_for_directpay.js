'use strict';

/**
 * DirectPay (LKR) activation now sets organizations.is_lkr_billing, which the billing page uses to
 * show the subscription's charge, paid seats, renewal status and card. Before that the flag was set
 * by hand, so owners who already pay through DirectPay may not have it. Mark them.
 *
 * The subscription tables belong to the licensing schema, so this is skipped where they do not exist.
 */
exports.up = (pgm) => pgm.sql(`
  DO $$
  BEGIN
    IF to_regclass('licensing_custom_subs') IS NOT NULL
       AND to_regclass('licensing_payment_gateways') IS NOT NULL THEN
      UPDATE organizations o
         SET is_lkr_billing = TRUE
       WHERE COALESCE(o.is_lkr_billing, FALSE) IS FALSE
         AND EXISTS (
           SELECT 1
             FROM licensing_custom_subs cs
             JOIN licensing_payment_gateways pg ON pg.id = cs.payment_gateway_id
            WHERE cs.user_id = o.user_id
              AND pg.name = 'directpay'
         );
    END IF;
  END $$;
`);

exports.down = () => {
  // Not reversed: the flag cannot be told apart from one an operator set by hand.
};
