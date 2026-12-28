'use strict';

/**
 * Phase 1 of the organization onboarding work: invite-first signup.
 *
 * Until now every signup created a user, an organization, a team, four roles, an owner
 * membership and (cloud) a Business trial, even when the person arrived through an
 * invitation. Invitees ended up with an unused "shadow" organization.
 *
 * This migration redefines the three registration functions that the claim guard
 * (1794260002000_secure_registration_claims) wraps. The guard stays in front of them.
 *
 * Behaviour is driven by two keys the application adds to the JSON body:
 *   - invite_first      'true' => a valid invitation claim creates ONLY the user; the user joins
 *                       the inviter's team with the invited role. Anything else keeps the legacy
 *                       behaviour (own workspace + membership), so the feature can be switched off.
 *   - lazy_workspace    'true' (only together with invite_first) => a signup that did NOT claim an
 *                       invitation creates only the user. The organization, team and trial are created
 *                       later by create_signup_workspace when the person finishes account setup.
 *   - email_verification 'true' => the new password account has to prove its address
 *                       (users.email_verification_required, read by users_email_verification_guard).
 *   - deployment_mode   'self_hosted' => SELF_HOSTED / active license, no plan trial (this also
 *                       repairs 1791775639912, which re-introduced trial organizations on
 *                       self-hosted installs). Anything else => cloud behaviour (trial).
 *
 * Also:
 *   - Google/Apple sign-ins carry a provider-verified email, so with invite_first they claim
 *     pending invitations addressed to that email even without link parameters. Email/password
 *     signup does not (the address is not verified), it still needs the signed invitation link.
 *   - Invited signups are marked setup_completed on every path (Google previously did not on
 *     self-hosted installs).
 *   - users.signed_up_via_invitation records how the account started, for signup analytics.
 *   - set_active_team no longer nulls active_team for a user who owns no team.
 *
 * Rollback: set INVITE_FIRST_SIGNUP off in the application, or run down(), which restores the
 * previous functions (kept under a _pre_onboarding name).
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS email_verification_required BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS signed_up_via_invitation BOOLEAN NOT NULL DEFAULT FALSE;

-- Keep the previous definitions so down() can restore them.
ALTER FUNCTION register_user_before_claim_guard(json) RENAME TO register_user_pre_onboarding;
ALTER FUNCTION register_google_user_before_claim_guard(json) RENAME TO register_google_user_pre_onboarding;
ALTER FUNCTION register_apple_user_before_claim_guard(json) RENAME TO register_apple_user_pre_onboarding;
ALTER FUNCTION set_active_team(uuid, uuid) RENAME TO set_active_team_pre_onboarding;

-- Creates the organization, team, default roles and owner membership for a user, and starts the
-- cloud trial. Shared by every registration path and reusable for explicit workspace creation.
CREATE OR REPLACE FUNCTION create_signup_workspace(_user_id uuid, _org_name text, _team_name text,
                                                    _deployment_mode text, _cloud_license_key text)
    RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _organization_id  UUID;
    _team_id          UUID;
    _role_id          UUID;
    _business_plan_id UUID;
    _trial_id         UUID;
    _self_hosted      BOOLEAN := COALESCE(_deployment_mode, '') = 'self_hosted';
BEGIN
    INSERT INTO organizations (user_id, organization_name, contact_number, contact_number_secondary,
                               trial_in_progress, trial_expire_date, subscription_status, license_type_id)
    VALUES (_user_id, _org_name, NULL, NULL, TRUE, CURRENT_DATE + INTERVAL '9999 days',
            CASE WHEN _self_hosted THEN 'active' ELSE 'trialing' END,
            (SELECT id
             FROM sys_license_types
             WHERE key = CASE WHEN _self_hosted THEN 'SELF_HOSTED' ELSE _cloud_license_key END))
    RETURNING id INTO _organization_id;

    IF NOT EXISTS(SELECT 1 FROM organization_working_days WHERE organization_id = _organization_id) THEN
        INSERT INTO organization_working_days (organization_id, monday, tuesday, wednesday, thursday, friday,
                                               saturday, sunday)
        VALUES (_organization_id, TRUE, TRUE, TRUE, TRUE, TRUE, TRUE, TRUE);
    END IF;

    INSERT INTO teams (name, user_id, organization_id)
    VALUES (_team_name, _user_id, _organization_id)
    RETURNING id INTO _team_id;

    INSERT INTO roles (name, team_id, default_role) VALUES ('Member', _team_id, TRUE);
    INSERT INTO roles (name, team_id, admin_role) VALUES ('Admin', _team_id, TRUE);
    INSERT INTO roles (name, team_id, admin_role) VALUES ('Team Lead', _team_id, TRUE);
    INSERT INTO roles (name, team_id, owner) VALUES ('Owner', _team_id, TRUE) RETURNING id INTO _role_id;

    INSERT INTO team_members (user_id, team_id, role_id) VALUES (_user_id, _team_id, _role_id);

    UPDATE users SET active_team = _team_id WHERE id = _user_id;

    -- Self-hosted deployments are licensed at the deployment level; no plan trial is started.
    IF NOT _self_hosted THEN
        SELECT id
        INTO _business_plan_id
        FROM licensing_plan_tiers
        WHERE tier_name = 'BUSINESS_LARGE'
          AND trial_enabled = TRUE;

        IF _business_plan_id IS NOT NULL THEN
            BEGIN
                SELECT start_plan_trial(_user_id, _organization_id, _business_plan_id) INTO _trial_id;
            EXCEPTION
                WHEN OTHERS THEN
                    RAISE WARNING 'Failed to auto-start business trial for user %: %', _user_id, SQLERRM;
            END;
        END IF;
    END IF;

    RETURN JSON_BUILD_OBJECT('organization_id', _organization_id, 'team_id', _team_id, 'trial_id', _trial_id);
END;
$$;

-- Links a freshly created user to the team member row they were invited as.
-- Returns FALSE when the invitation is not (or no longer) claimable.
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
    SET active_team = _team_id, setup_completed = TRUE, signed_up_via_invitation = TRUE
    WHERE id = _user_id;
    RETURN TRUE;
END;
$$;

-- Claims every pending invitation addressed to a provider-verified email. Returns the team of the
-- most recent invitation (the one the user lands in), or NULL when there was nothing to claim.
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

-- Email / password registration
CREATE OR REPLACE FUNCTION register_user_before_claim_guard(_body json) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _user_id           UUID;
    _team_id           UUID;
    _trimmed_email     TEXT;
    _trimmed_name      TEXT;
    _trimmed_team_name TEXT;
    _invite_first      BOOLEAN := COALESCE(_body ->> 'invite_first', 'false') = 'true';
    _lazy              BOOLEAN := COALESCE(_body ->> 'invite_first', 'false') = 'true'
                                  AND COALESCE(_body ->> 'lazy_workspace', 'false') = 'true';
    _invited_team      UUID := NULLIF(_body ->> 'invited_team_id', '')::UUID;
    _invited_member    UUID := NULLIF(_body ->> 'team_member_id', '')::UUID;
    _workspace         JSON;
    _trial_id          UUID;
BEGIN
    _trimmed_email = LOWER(TRIM((_body ->> 'email')));
    _trimmed_name = TRIM((_body ->> 'name'));
    _trimmed_team_name = TRIM((_body ->> 'team_name'));

    IF EXISTS(SELECT email FROM users WHERE LOWER(email) = _trimmed_email) THEN
        RAISE 'EMAIL_EXISTS_ERROR:%', (_body ->> 'email');
    END IF;

    IF _invited_team IS NOT NULL AND NOT EXISTS(SELECT id
                                                FROM email_invitations
                                                WHERE team_id = _invited_team
                                                  AND LOWER(email) = _trimmed_email) THEN
        RAISE 'ERROR_INVALID_JOINING_EMAIL';
    END IF;

    INSERT INTO users (name, email, password, timezone_id, email_verification_required)
    VALUES (_trimmed_name, _trimmed_email, (_body ->> 'password'),
            COALESCE((SELECT id FROM timezones WHERE name = (_body ->> 'timezone')),
                     (SELECT id FROM timezones WHERE name = 'UTC')),
            COALESCE(_body ->> 'email_verification', 'false') = 'true')
    RETURNING id INTO _user_id;

    -- Invite-first: the invited person joins the inviter's team and gets nothing of their own.
    IF _invite_first AND _invited_team IS NOT NULL AND _invited_member IS NOT NULL
        AND claim_signup_invitation(_user_id, _invited_team, _invited_member) THEN
        RETURN JSON_BUILD_OBJECT('id', _user_id, 'name', _trimmed_name, 'email', _trimmed_email,
                                 'team_id', _invited_team, 'trial_id', NULL, 'joined_existing', TRUE);
    END IF;

    -- Lazy workspace: nothing is created until the person chooses to create a workspace.
    IF _lazy THEN
        RETURN JSON_BUILD_OBJECT('id', _user_id, 'name', _trimmed_name, 'email', _trimmed_email,
                                 'team_id', NULL, 'trial_id', NULL, 'needs_workspace', TRUE);
    END IF;

    -- Legacy path: own workspace first, then join the invited team.
    _workspace = create_signup_workspace(_user_id, COALESCE(_trimmed_team_name, _trimmed_name),
                                         _trimmed_team_name, _body ->> 'deployment_mode', 'TRIAL');
    _team_id = (_workspace ->> 'team_id')::UUID;
    _trial_id = (_workspace ->> 'trial_id')::UUID;

    IF _invited_team IS NOT NULL THEN
        UPDATE users
        SET active_team = _invited_team, setup_completed = TRUE, signed_up_via_invitation = TRUE
        WHERE id = _user_id;
    END IF;

    IF _invited_member IS NOT NULL THEN
        UPDATE team_members SET user_id = _user_id WHERE id = _invited_member;
        DELETE
        FROM email_invitations
        WHERE LOWER(email) = _trimmed_email
          AND team_member_id = _invited_member;
    END IF;

    RETURN JSON_BUILD_OBJECT('id', _user_id, 'name', _trimmed_name, 'email', _trimmed_email,
                             'team_id', _team_id, 'trial_id', _trial_id);
END;
$$;

-- Google registration
CREATE OR REPLACE FUNCTION register_google_user_before_claim_guard(_body json) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _user_id        UUID;
    _name           TEXT := (_body ->> 'displayName')::TEXT;
    _email          TEXT := LOWER(TRIM((_body ->> 'email')::TEXT));
    _google_id      TEXT := (_body ->> 'id');
    _invite_first   BOOLEAN := COALESCE(_body ->> 'invite_first', 'false') = 'true';
    _lazy           BOOLEAN := COALESCE(_body ->> 'invite_first', 'false') = 'true'
                               AND COALESCE(_body ->> 'lazy_workspace', 'false') = 'true';
    _invited_team   UUID := NULLIF(_body ->> 'team', '')::UUID;
    _invited_member UUID := NULLIF(_body ->> 'member_id', '')::UUID;
    _claimed_team   UUID;
    _workspace      JSON;
    _trial_id       UUID;
BEGIN
    INSERT INTO users (name, email, google_id, timezone_id)
    VALUES (_name, _email, _google_id, COALESCE((SELECT id FROM timezones WHERE name = (_body ->> 'timezone')),
                                                (SELECT id FROM timezones WHERE name = 'UTC')))
    RETURNING id INTO _user_id;

    IF _invite_first THEN
        IF _invited_team IS NOT NULL AND _invited_member IS NOT NULL THEN
            IF claim_signup_invitation(_user_id, _invited_team, _invited_member) THEN
                _claimed_team = _invited_team;
            END IF;
        ELSE
            -- Google verified this email, so invitations addressed to it can be claimed without a link.
            _claimed_team = claim_pending_invitations_by_email(_user_id, _email);
        END IF;

        IF _claimed_team IS NOT NULL THEN
            RETURN JSON_BUILD_OBJECT('id', _user_id, 'email', _email, 'google_id', _google_id,
                                     'trial_id', NULL, 'joined_existing', TRUE);
        END IF;
    END IF;

    IF _lazy THEN
        RETURN JSON_BUILD_OBJECT('id', _user_id, 'email', _email, 'google_id', _google_id, 'trial_id', NULL,
                                 'needs_workspace', TRUE);
    END IF;

    _workspace = create_signup_workspace(_user_id, COALESCE(TRIM((_body ->> 'team_name')::TEXT), _name),
                                         COALESCE(TRIM((_body ->> 'team_name')::TEXT), _name),
                                         _body ->> 'deployment_mode', NULL);
    _trial_id = (_workspace ->> 'trial_id')::UUID;

    IF _invited_team IS NOT NULL AND _invited_member IS NOT NULL THEN
        PERFORM claim_signup_invitation(_user_id, _invited_team, _invited_member);
    END IF;

    RETURN JSON_BUILD_OBJECT('id', _user_id, 'email', _email, 'google_id', _google_id, 'trial_id', _trial_id);
END
$$;

-- Apple registration
CREATE OR REPLACE FUNCTION register_apple_user_before_claim_guard(_body json) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _user_id        UUID;
    _name           TEXT := COALESCE((_body ->> 'displayName')::TEXT, 'Apple User');
    _email          TEXT := (_body ->> 'email')::TEXT;
    _apple_id       TEXT := (_body ->> 'id')::TEXT;
    _invite_first   BOOLEAN := COALESCE(_body ->> 'invite_first', 'false') = 'true';
    _lazy           BOOLEAN := COALESCE(_body ->> 'invite_first', 'false') = 'true'
                               AND COALESCE(_body ->> 'lazy_workspace', 'false') = 'true';
    _invited_team   UUID := NULLIF(_body ->> 'team', '')::UUID;
    _invited_member UUID := NULLIF(_body ->> 'member_id', '')::UUID;
    _claimed_team   UUID;
    _workspace      JSON;
    _trial_id       UUID;
BEGIN
    IF _apple_id IS NULL THEN
        RAISE EXCEPTION 'Apple ID (sub) is required for user registration';
    END IF;

    INSERT INTO users (name, email, apple_id, timezone_id)
    VALUES (_name, _email, _apple_id,
            COALESCE((SELECT id FROM timezones WHERE name = (_body ->> 'timezone')),
                     (SELECT id FROM timezones WHERE name = 'UTC')))
    RETURNING id INTO _user_id;

    IF _invite_first THEN
        IF _invited_team IS NOT NULL AND _invited_member IS NOT NULL THEN
            IF claim_signup_invitation(_user_id, _invited_team, _invited_member) THEN
                _claimed_team = _invited_team;
            END IF;
        ELSE
            _claimed_team = claim_pending_invitations_by_email(_user_id, _email);
        END IF;

        IF _claimed_team IS NOT NULL THEN
            RETURN JSON_BUILD_OBJECT('id', _user_id, 'email', _email, 'apple_id', _apple_id, 'name', _name,
                                     'active_team', _claimed_team, 'trial_id', NULL, 'joined_existing', TRUE);
        END IF;
    END IF;

    IF _lazy THEN
        RETURN JSON_BUILD_OBJECT('id', _user_id, 'email', _email, 'apple_id', _apple_id, 'name', _name,
                                 'active_team', NULL, 'trial_id', NULL, 'needs_workspace', TRUE);
    END IF;

    _workspace = create_signup_workspace(_user_id, COALESCE(TRIM((_body ->> 'team_name')::TEXT), _name),
                                         COALESCE(TRIM((_body ->> 'team_name')::TEXT), _name),
                                         _body ->> 'deployment_mode', NULL);
    _trial_id = (_workspace ->> 'trial_id')::UUID;

    IF _invited_team IS NOT NULL AND _invited_member IS NOT NULL THEN
        PERFORM claim_signup_invitation(_user_id, _invited_team, _invited_member);
    END IF;

    RETURN JSON_BUILD_OBJECT('id', _user_id, 'email', _email, 'apple_id', _apple_id, 'name', _name,
                             'active_team', (SELECT active_team FROM users WHERE id = _user_id),
                             'trial_id', _trial_id);
END
$$;

-- A user who owns no team (an invitee) must keep their current team instead of being reset to NULL.
CREATE OR REPLACE FUNCTION set_active_team(_user_id uuid, _team_id uuid) RETURNS void
    LANGUAGE plpgsql
AS
$$
BEGIN
    IF EXISTS(SELECT id FROM team_members WHERE team_id = _team_id AND user_id = _user_id) THEN
        UPDATE users SET active_team = _team_id WHERE id = _user_id;
    ELSE
        UPDATE users
        SET active_team = COALESCE(
                (SELECT id FROM teams WHERE user_id = users.id ORDER BY created_at LIMIT 1),
                (SELECT active_team FROM users u2 WHERE u2.id = users.id
                    AND EXISTS(SELECT 1 FROM team_members tm WHERE tm.team_id = u2.active_team AND tm.user_id = u2.id)),
                (SELECT tm.team_id FROM team_members tm WHERE tm.user_id = users.id ORDER BY tm.created_at LIMIT 1))
        WHERE id = _user_id;
    END IF;
END;
$$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
    DROP FUNCTION register_user_before_claim_guard(json);
    ALTER FUNCTION register_user_pre_onboarding(json) RENAME TO register_user_before_claim_guard;
    DROP FUNCTION register_google_user_before_claim_guard(json);
    ALTER FUNCTION register_google_user_pre_onboarding(json) RENAME TO register_google_user_before_claim_guard;
    DROP FUNCTION register_apple_user_before_claim_guard(json);
    ALTER FUNCTION register_apple_user_pre_onboarding(json) RENAME TO register_apple_user_before_claim_guard;
    DROP FUNCTION set_active_team(uuid, uuid);
    ALTER FUNCTION set_active_team_pre_onboarding(uuid, uuid) RENAME TO set_active_team;
    DROP FUNCTION claim_pending_invitations_by_email(uuid, text);
    DROP FUNCTION claim_signup_invitation(uuid, uuid, uuid);
    DROP FUNCTION create_signup_workspace(uuid, text, text, text, text);
    ALTER TABLE users
        DROP COLUMN IF EXISTS email_verification_required,
        DROP COLUMN IF EXISTS signed_up_via_invitation;
  `);
};
