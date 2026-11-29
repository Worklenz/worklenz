-- Run against a disposable database with the Worklenz schema and billing migration.
BEGIN;
DO $test$
DECLARE
    owner_id uuid := uuid_generate_v4();
    details jsonb;
BEGIN
    INSERT INTO users (id, name, email, timezone_id)
    VALUES (owner_id, 'Billing fixture', owner_id || '@example.org', (SELECT id FROM timezones LIMIT 1));
    INSERT INTO organizations (organization_name, user_id) VALUES ('Billing fixture', owner_id);
    INSERT INTO licensing_admin_users (id, name, username, phone_no) VALUES (owner_id, 'Fixture', owner_id::text, '000000');
    INSERT INTO licensing_coupon_codes
        (coupon_code, created_by, redeemed_by, is_redeemed, is_refunded, team_members_limit)
    VALUES
        ('valid-' || owner_id, owner_id, owner_id, TRUE, FALSE, 5),
        ('refund-' || owner_id, owner_id, owner_id, TRUE, TRUE, 9),
        ('unused-' || owner_id, owner_id, owner_id, FALSE, FALSE, 12);

    details := get_billing_info(owner_id)::jsonb;
    IF (details ->> 'is_ltd_user')::boolean IS DISTINCT FROM TRUE
        OR (details ->> 'ltd_users')::integer IS DISTINCT FROM 5
        OR (details ->> 'redeemed_codes_count')::integer IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'Expected one valid five-seat code, got %', details;
    END IF;

    UPDATE licensing_coupon_codes SET is_refunded = TRUE WHERE redeemed_by = owner_id AND is_redeemed;
    details := get_billing_info(owner_id)::jsonb;
    IF (details ->> 'is_ltd_user')::boolean IS DISTINCT FROM FALSE
        OR coalesce((details ->> 'ltd_users')::integer, 0) <> 0
        OR (details ->> 'redeemed_codes_count')::integer IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Expected zero remaining codes and seats, got %', details;
    END IF;
END
$test$;
ROLLBACK;
