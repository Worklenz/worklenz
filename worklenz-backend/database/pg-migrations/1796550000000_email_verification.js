'use strict';

/**
 * Phase 2.5: email verification.
 *
 * Signup never verified the address, so anyone could register someone else's email. Add
 * users.email_verified_at and keep it trustworthy in the database, so every code path (including
 * any added later) gets the same guarantees:
 *
 *  - Google/Apple accounts are verified on insert: the provider verified the address.
 *  - Linking Google/Apple to an existing UNVERIFIED email account verifies it and clears its
 *    password and sessions. Whoever first registered the address with a password never proved they
 *    own it; the provider just did. (Previously that person kept password access to the real
 *    owner's account.) The owner can set a new password through "forgot password".
 *  - Changing an address clears verification.
 *  - Claiming an invitation verifies the address (the invitation email proved control, and signup
 *    must use the invited address). Claiming pending invitations by email now requires a verified
 *    address.
 *
 * Existing OAuth users are backfilled as verified. Existing password users stay unverified until
 * they verify; nothing is blocked for them today, the gates apply to new features.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP WITH TIME ZONE;

    UPDATE users
    SET email_verified_at = COALESCE(created_at, CURRENT_TIMESTAMP)
    WHERE email_verified_at IS NULL
      AND (google_id IS NOT NULL OR apple_id IS NOT NULL);

    CREATE OR REPLACE FUNCTION users_email_verification_guard() RETURNS trigger
        LANGUAGE plpgsql
    AS
    $$
    BEGIN
        IF TG_OP = 'INSERT' THEN
            IF NEW.email_verified_at IS NULL AND (NEW.google_id IS NOT NULL OR NEW.apple_id IS NOT NULL) THEN
                NEW.email_verified_at := CURRENT_TIMESTAMP;
            END IF;
            RETURN NEW;
        END IF;

        -- A new address is unproven, unless the same statement verified it explicitly.
        IF NEW.email IS DISTINCT FROM OLD.email
            AND NEW.email_verified_at IS NOT DISTINCT FROM OLD.email_verified_at THEN
            NEW.email_verified_at := NULL;
        END IF;

        -- A provider that verified the address was linked to an unverified email account.
        IF OLD.email_verified_at IS NULL AND NEW.email_verified_at IS NULL
            AND ((OLD.google_id IS NULL AND NEW.google_id IS NOT NULL)
                OR (OLD.apple_id IS NULL AND NEW.apple_id IS NOT NULL)) THEN
            NEW.email_verified_at := CURRENT_TIMESTAMP;
            NEW.password := NULL;
            DELETE FROM pg_sessions
            WHERE sess::jsonb @> jsonb_build_object(
                    'passport', jsonb_build_object('user', jsonb_build_object('id', NEW.id::text)))
               OR sess::jsonb #>> '{passport,user}' = NEW.id::text;
        END IF;

        RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS users_email_verification_guard ON users;
    CREATE TRIGGER users_email_verification_guard
        BEFORE INSERT OR UPDATE OF email, google_id, apple_id, email_verified_at
        ON users
        FOR EACH ROW
    EXECUTE FUNCTION users_email_verification_guard();

    -- Keep the previous definitions so down() can restore them.
    ALTER FUNCTION claim_signup_invitation(uuid, uuid, uuid) RENAME TO claim_signup_invitation_pre_verification;
    ALTER FUNCTION claim_pending_invitations_by_email(uuid, text) RENAME TO claim_pending_invitations_pre_verification;

    -- Links a new user to the team member row they were invited as (see 1796530000000).
    CREATE OR REPLACE FUNCTION claim_signup_invitation(_user_id uuid, _team_id uuid, _team_member_id uuid)
        RETURNS boolean
        LANGUAGE plpgsql
    AS
    $$
    BEGIN
        UPDATE team_members
        SET user_id = _user_id
        WHERE id = _team_member_id
          AND team_id = _team_id
          AND user_id IS NULL;

        IF NOT FOUND THEN
            RETURN FALSE;
        END IF;

        DELETE FROM email_invitations WHERE team_id = _team_id AND team_member_id = _team_member_id;

        UPDATE users
        SET active_team = _team_id,
            setup_completed = TRUE,
            signed_up_via_invitation = TRUE,
            email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP)
        WHERE id = _user_id;
        RETURN TRUE;
    END;
    $$;

    -- Invitations addressed to an email may only be claimed by an account that proved that email.
    CREATE OR REPLACE FUNCTION claim_pending_invitations_by_email(_user_id uuid, _email text)
        RETURNS uuid
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _row         RECORD;
        _active_team UUID;
    BEGIN
        IF NULLIF(TRIM(COALESCE(_email, '')), '') IS NULL THEN
            RETURN NULL;
        END IF;

        IF NOT EXISTS(SELECT 1
                      FROM users
                      WHERE id = _user_id
                        AND email_verified_at IS NOT NULL
                        AND LOWER(TRIM(email)) = LOWER(TRIM(_email))) THEN
            RETURN NULL;
        END IF;

        FOR _row IN
            SELECT x.team_member_id, x.team_id
            FROM (SELECT DISTINCT ON (tm.id) tm.id AS team_member_id, tm.team_id, ei.created_at
                  FROM email_invitations ei
                           JOIN team_members tm ON tm.id = ei.team_member_id AND tm.team_id = ei.team_id
                  WHERE LOWER(TRIM(ei.email)) = LOWER(TRIM(_email))
                    AND tm.user_id IS NULL
                    AND tm.active IS TRUE
                  ORDER BY tm.id, ei.created_at DESC) x
            ORDER BY x.created_at
            LOOP
                IF claim_signup_invitation(_user_id, _row.team_id, _row.team_member_id) THEN
                    _active_team := _row.team_id;
                END IF;
            END LOOP;

        RETURN _active_team;
    END;
    $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  // The column stays, so rolling back does not forget which addresses were verified.
  pgm.sql(`
    DROP TRIGGER IF EXISTS users_email_verification_guard ON users;
    DROP FUNCTION IF EXISTS users_email_verification_guard();
    DROP FUNCTION claim_pending_invitations_by_email(uuid, text);
    DROP FUNCTION claim_signup_invitation(uuid, uuid, uuid);
    ALTER FUNCTION claim_pending_invitations_pre_verification(uuid, text) RENAME TO claim_pending_invitations_by_email;
    ALTER FUNCTION claim_signup_invitation_pre_verification(uuid, uuid, uuid) RENAME TO claim_signup_invitation;
  `);
};
