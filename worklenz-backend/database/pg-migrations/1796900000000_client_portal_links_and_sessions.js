'use strict';

/**
 * Clients redesign, phase 2.
 *
 * - client_contacts: two extras per person. Existing people keep what they have today (everyone sees
 *   invoices, only a Client Admin approves). Everyone added later starts without either: the
 *   application sets both, and the default covers an older backend, which doesn't know the columns.
 * - client_portal_magic_links: single-use sign-in links a team member shares with one contact. Only a
 *   hash of the token is stored.
 * - client_user_sessions: one row per signed-in device, so a session can be ended on the server. Not
 *   client_portal_sessions, an unused 2025 table that belongs to the old client_relationships design.
 * - client_portal_settings: message templates and which events offer "Send on WhatsApp".
 */

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE client_contacts
    ADD COLUMN IF NOT EXISTS can_approve  BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS sees_billing BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE client_contacts ALTER COLUMN sees_billing SET DEFAULT FALSE;

  CREATE TABLE client_portal_magic_links (
    id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    team_id            UUID NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    client_id          UUID NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
    contact_id         UUID NOT NULL REFERENCES client_contacts (id) ON DELETE CASCADE,
    target_type        TEXT,
    target_id          UUID,
    token_hash         TEXT NOT NULL UNIQUE,
    created_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
    created_by_name    TEXT NOT NULL,
    expires_at         TIMESTAMPTZ NOT NULL,
    consumed_at        TIMESTAMPTZ,
    revoked_at         TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT client_portal_magic_links_target_type_check
      CHECK (target_type IN ('approval', 'change_request', 'invoice', 'thread', 'project')),
    CONSTRAINT client_portal_magic_links_target_check
      CHECK ((target_type IS NULL) = (target_id IS NULL))
  );

  CREATE INDEX idx_client_portal_magic_links_unused
    ON client_portal_magic_links (contact_id)
    WHERE consumed_at IS NULL AND revoked_at IS NULL;
  CREATE INDEX idx_client_portal_magic_links_client
    ON client_portal_magic_links (client_id);

  -- team_id, client_id and contact_id are set for a link session only: it may never act anywhere else.
  -- An email-code session belongs to the login, which can hold several workspaces.
  CREATE TABLE client_user_sessions (
    id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    client_user_id UUID NOT NULL REFERENCES client_users (id) ON DELETE CASCADE,
    auth_method    TEXT NOT NULL,
    team_id        UUID REFERENCES teams (id) ON DELETE CASCADE,
    client_id      UUID REFERENCES clients (id) ON DELETE CASCADE,
    contact_id     UUID REFERENCES client_contacts (id) ON DELETE CASCADE,
    magic_link_id  UUID REFERENCES client_portal_magic_links (id) ON DELETE SET NULL,
    user_agent     TEXT,
    last_used_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at     TIMESTAMPTZ NOT NULL,
    revoked_at     TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT client_user_sessions_auth_method_check CHECK (auth_method IN ('otp', 'link')),
    CONSTRAINT client_user_sessions_link_scope_check
      CHECK (auth_method = 'otp' OR (team_id IS NOT NULL AND client_id IS NOT NULL AND contact_id IS NOT NULL))
  );

  CREATE INDEX idx_client_user_sessions_user
    ON client_user_sessions (client_user_id) WHERE revoked_at IS NULL;
  CREATE INDEX idx_client_user_sessions_contact
    ON client_user_sessions (contact_id) WHERE contact_id IS NOT NULL;
  CREATE INDEX idx_client_user_sessions_client
    ON client_user_sessions (client_id) WHERE client_id IS NOT NULL;

  ALTER TABLE client_portal_settings
    ADD COLUMN IF NOT EXISTS message_templates JSONB,
    ADD COLUMN IF NOT EXISTS client_whatsapp_events JSONB NOT NULL DEFAULT
      '{"approval_request":true,"comment_or_reply":false,"file_shared":false,"milestone_change":false,"project_update":false,"change_request_update":false,"access_changes":true}'::jsonb;
`);

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => pgm.sql(`
  ALTER TABLE client_portal_settings
    DROP COLUMN IF EXISTS client_whatsapp_events,
    DROP COLUMN IF EXISTS message_templates;
  DROP TABLE IF EXISTS client_user_sessions;
  DROP TABLE IF EXISTS client_portal_magic_links;
  ALTER TABLE client_contacts
    DROP COLUMN IF EXISTS sees_billing,
    DROP COLUMN IF EXISTS can_approve;
`);
