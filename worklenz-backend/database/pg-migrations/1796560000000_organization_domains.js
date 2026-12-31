'use strict';

/**
 * Phase 3: domain discovery and join requests.
 *
 * 1. Grandfather accounts that were never asked to verify their address. The provider-link rule
 *    in users_email_verification_guard (clear password and sessions, mark verified) is right for
 *    new accounts but would surprise an established password user who signs in with Google for the
 *    first time. Those accounts keep the old behaviour: the provider is linked, nothing is wiped
 *    and they are NOT marked verified (activity does not prove they own the address).
 *    Exempt means the account was not created while EMAIL_VERIFICATION_ENABLED was on:
 *    registration stores that per account (users.email_verification_required, 1796530000000), so
 *    turning the feature off and on again never changes how an existing account is treated.
 * 2. non_claimable_email_domains: public mailbox providers can never be claimed by an organization.
 * 3. organization_domains: a domain an organization proved it controls, and what a matching
 *    person may do (join_policy). Only one organization can hold a VERIFIED domain.
 * 4. organization_join_requests: a verified-email user at a verified domain asks to join; an admin
 *    approves through the normal invite flow, so plan seat limits still apply.
 * 5. discover_organizations_for_user: what the "Join your team" screen shows.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

const PUBLIC_DOMAINS = [
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com',
  'ymail.com', 'rocketmail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me',
  'protonmail.com', 'pm.me', 'zoho.com', 'zohomail.com', 'gmx.com', 'gmx.net', 'gmx.de', 'mail.com',
  'yandex.com', 'yandex.ru', 'mail.ru', 'inbox.com', 'fastmail.com', 'hey.com', 'tutanota.com',
  'tuta.io', 'qq.com', '163.com', '126.com', 'sina.com', 'naver.com', 'daum.net', 'hotmail.co.uk',
  'yahoo.co.uk', 'yahoo.co.in', 'yahoo.co.jp', 'outlook.fr', 'hotmail.fr', 'yahoo.fr', 'web.de',
  't-online.de', 'orange.fr', 'free.fr', 'libero.it', 'live.co.uk', 'att.net', 'comcast.net',
  'verizon.net', 'sbcglobal.net', 'btinternet.com', 'rediffmail.com', 'example.com',
];

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  const publicValues = PUBLIC_DOMAINS.map((d) => `('${d}')`).join(', ');

  pgm.sql(`
    -- 1. grandfathering ------------------------------------------------------------------------
    CREATE OR REPLACE FUNCTION users_email_verification_guard() RETURNS trigger
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _revoke_access BOOLEAN := FALSE;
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

        -- A provider that verified the address was linked to an unverified email account that was
        -- created with verification on. Other accounts keep the previous behaviour (see header).
        IF OLD.email_verified_at IS NULL AND NEW.email_verified_at IS NULL
            AND ((OLD.google_id IS NULL AND NEW.google_id IS NOT NULL)
                OR (OLD.apple_id IS NULL AND NEW.apple_id IS NOT NULL))
            AND OLD.email_verification_required THEN
            NEW.email_verified_at := CURRENT_TIMESTAMP;
            NEW.password := NULL;
            _revoke_access := TRUE;
        END IF;

        -- The owner of the address took over such an account through "forgot password".
        IF OLD.email_verification_required AND OLD.email_verified_at IS NULL AND NEW.email_verified_at IS NOT NULL
            AND NEW.password IS DISTINCT FROM OLD.password THEN
            _revoke_access := TRUE;
        END IF;

        -- Everything the previous password holder opened has to end with it, connected apps included.
        IF _revoke_access THEN
            NEW.access_epoch := OLD.access_epoch + 1;
            -- Codes first: this waits for an exchange in progress, whose connection is then revoked too.
            DELETE FROM mcp_authorization_codes WHERE user_id = NEW.id;
            UPDATE mcp_connections SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = NEW.id AND revoked_at IS NULL;
            DELETE FROM pg_sessions
            WHERE sess::jsonb @> jsonb_build_object(
                    'passport', jsonb_build_object('user', jsonb_build_object('id', NEW.id::text)))
               OR sess::jsonb #>> '{passport,user}' = NEW.id::text;
            -- Open sockets outlive their session, so every server closes its own (see
            -- db-user-sessions-revoked.ts). Delivered on commit: never lost, never sent for a rollback.
            PERFORM pg_notify('user_sessions_revoked', NEW.id::text);
        END IF;

        RETURN NEW;
    END;
    $$;

    -- 2. domains that can never be claimed -------------------------------------------------------
    CREATE TABLE IF NOT EXISTS non_claimable_email_domains (
        domain TEXT PRIMARY KEY
    );
    INSERT INTO non_claimable_email_domains (domain) VALUES ${publicValues} ON CONFLICT DO NOTHING;

    -- 3. organization domains ---------------------------------------------------------------------
    CREATE TABLE IF NOT EXISTS organization_domains (
        id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id    UUID                     NOT NULL REFERENCES organizations ON DELETE CASCADE,
        domain             TEXT                     NOT NULL,
        verification_method TEXT                    NOT NULL DEFAULT 'DNS_TXT'
            CONSTRAINT organization_domains_method_check CHECK (verification_method IN ('DNS_TXT', 'EMAIL')),
        verification_token TEXT                     NOT NULL,
        status             TEXT                     NOT NULL DEFAULT 'PENDING'
            CONSTRAINT organization_domains_status_check CHECK (status IN ('PENDING', 'VERIFIED', 'FAILED')),
        -- OFF: matching people are not offered the organization. REQUEST: they may ask to join and an
        -- admin approves. (AUTO is intentionally not offered until seat handling is shared.)
        join_policy        TEXT                     NOT NULL DEFAULT 'REQUEST'
            CONSTRAINT organization_domains_policy_check CHECK (join_policy IN ('OFF', 'REQUEST')),
        verified_at        TIMESTAMP WITH TIME ZONE,
        last_checked_at    TIMESTAMP WITH TIME ZONE,
        check_expires_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP + INTERVAL '7 days',
        created_by         UUID REFERENCES users ON DELETE SET NULL,
        created_at         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT organization_domains_org_domain_uindex UNIQUE (organization_id, domain)
    );
    -- Only one organization can hold a verified domain.
    CREATE UNIQUE INDEX IF NOT EXISTS organization_domains_verified_domain_uindex
        ON organization_domains (domain) WHERE status = 'VERIFIED';

    -- 4. join requests -------------------------------------------------------------------------------
    CREATE TABLE IF NOT EXISTS organization_join_requests (
        id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID                     NOT NULL REFERENCES organizations ON DELETE CASCADE,
        user_id         UUID                     NOT NULL REFERENCES users ON DELETE CASCADE,
        email           TEXT                     NOT NULL,
        status          TEXT                     NOT NULL DEFAULT 'PENDING'
            CONSTRAINT organization_join_requests_status_check
                CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
        decided_by      UUID REFERENCES users ON DELETE SET NULL,
        decided_at      TIMESTAMP WITH TIME ZONE,
        team_id         UUID REFERENCES teams ON DELETE SET NULL,
        created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS organization_join_requests_pending_uindex
        ON organization_join_requests (organization_id, user_id) WHERE status = 'PENDING';
    CREATE INDEX IF NOT EXISTS organization_join_requests_org_status_index
        ON organization_join_requests (organization_id, status);

    -- 5. discovery -------------------------------------------------------------------------------------
    -- Organizations a user may ask to join: their email is verified, its domain is a VERIFIED domain of
    -- the organization with a policy other than OFF, and they are not already a member of it.
    CREATE OR REPLACE FUNCTION discover_organizations_for_user(_user_id uuid) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _domain TEXT;
        _result JSON;
    BEGIN
        -- The part after the last @: a quoted local part may contain others.
        SELECT LOWER(SUBSTRING(TRIM(u.email) FROM '@([^@]+)$'))
        INTO _domain
        FROM users u
        WHERE u.id = _user_id
          AND u.email_verified_at IS NOT NULL
          AND u.is_deleted IS NOT TRUE;

        IF _domain IS NULL OR _domain = '' THEN
            RETURN '[]'::json;
        END IF;

        SELECT COALESCE(JSON_AGG(ROW_TO_JSON(r) ORDER BY r.organization_name), '[]'::json)
        INTO _result
        FROM (SELECT o.id AS organization_id,
                     o.organization_name,
                     d.join_policy,
                     (SELECT COUNT(DISTINCT tm.user_id)
                      FROM team_members tm
                               JOIN teams t ON t.id = tm.team_id
                      WHERE t.organization_id = o.id
                        AND tm.user_id IS NOT NULL
                        AND tm.active IS TRUE)::INT AS member_count,
                     EXISTS(SELECT 1
                            FROM organization_join_requests jr
                            WHERE jr.organization_id = o.id
                              AND jr.user_id = _user_id
                              AND jr.status = 'PENDING') AS request_pending
              FROM organization_domains d
                       JOIN organizations o ON o.id = d.organization_id
              WHERE d.domain = _domain
                AND d.status = 'VERIFIED'
                AND d.join_policy <> 'OFF'
                AND NOT EXISTS(SELECT 1
                               FROM team_members tm
                                        JOIN teams t ON t.id = tm.team_id
                               WHERE t.organization_id = o.id
                                 AND tm.user_id = _user_id
                                 AND tm.active IS TRUE)) r;

        RETURN _result;
    END;
    $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  // The grandfathering rule is intentionally left in place. Everything else added here is dropped.
  pgm.sql(`
    DROP FUNCTION IF EXISTS discover_organizations_for_user(uuid);
    DROP TABLE IF EXISTS organization_join_requests;
    DROP TABLE IF EXISTS organization_domains;
    DROP TABLE IF EXISTS non_claimable_email_domains;
  `);
};
