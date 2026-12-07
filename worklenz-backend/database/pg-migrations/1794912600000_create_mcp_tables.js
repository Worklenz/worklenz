'use strict';

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
      id                         UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      client_id                  TEXT                                                NOT NULL UNIQUE,
      client_name                TEXT                                                NOT NULL,
      redirect_uris              TEXT[]                                              NOT NULL,
      grant_types                TEXT[]                   DEFAULT ARRAY['authorization_code', 'refresh_token'] NOT NULL,
      token_endpoint_auth_method TEXT                     DEFAULT 'none'             NOT NULL
        CHECK (token_endpoint_auth_method = 'none'),
      created_at                 TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_authorization_codes (
      id                    UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      code_hash             TEXT                                                NOT NULL UNIQUE,
      client_id             UUID                                                NOT NULL REFERENCES mcp_oauth_clients ON DELETE CASCADE,
      user_id               UUID                                                NOT NULL REFERENCES users ON DELETE CASCADE,
      team_id               UUID                                                NOT NULL REFERENCES teams ON DELETE CASCADE,
      organization_id       UUID                                                NOT NULL REFERENCES organizations ON DELETE CASCADE,
      scopes                TEXT[]                                              NOT NULL,
      redirect_uri          TEXT                                                NOT NULL,
      code_challenge        TEXT                                                NOT NULL,
      resource              TEXT,
      expires_at            TIMESTAMP WITH TIME ZONE                            NOT NULL,
      consumed_at           TIMESTAMP WITH TIME ZONE,
      created_at            TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_authorization_codes_expires_at
      ON mcp_authorization_codes (expires_at);

    -- One row per user + client + workspace grant. Token values are stored hashed only.
    CREATE TABLE IF NOT EXISTS mcp_connections (
      id                           UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      client_id                    UUID                                                NOT NULL REFERENCES mcp_oauth_clients ON DELETE CASCADE,
      user_id                      UUID                                                NOT NULL REFERENCES users ON DELETE CASCADE,
      team_id                      UUID                                                NOT NULL REFERENCES teams ON DELETE CASCADE,
      organization_id              UUID                                                NOT NULL REFERENCES organizations ON DELETE CASCADE,
      scopes                       TEXT[]                                              NOT NULL
        CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['read', 'write']::TEXT[]),
      access_token_hash            TEXT                                                NOT NULL UNIQUE,
      access_token_expires_at      TIMESTAMP WITH TIME ZONE                            NOT NULL,
      refresh_token_hash           TEXT                                                NOT NULL UNIQUE,
      previous_refresh_token_hashes TEXT[]                  DEFAULT ARRAY[]::TEXT[]    NOT NULL,
      refresh_token_expires_at     TIMESTAMP WITH TIME ZONE                            NOT NULL,
      last_used_at                 TIMESTAMP WITH TIME ZONE,
      revoked_at                   TIMESTAMP WITH TIME ZONE,
      revoked_by                   UUID                                                REFERENCES users ON DELETE SET NULL,
      created_at                   TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL,
      updated_at                   TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL
    );

    ALTER TABLE mcp_authorization_codes
      ADD COLUMN IF NOT EXISTS connection_id UUID REFERENCES mcp_connections ON DELETE SET NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS uidx_mcp_connections_active_grant
      ON mcp_connections (client_id, user_id, team_id) WHERE revoked_at IS NULL;

    CREATE INDEX IF NOT EXISTS idx_mcp_connections_org_active
      ON mcp_connections (organization_id) WHERE revoked_at IS NULL;

    CREATE INDEX IF NOT EXISTS idx_mcp_connections_user
      ON mcp_connections (user_id);

    -- One row per tool call. Never stores request or response text.
    CREATE TABLE IF NOT EXISTS mcp_tool_calls (
      id              UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      connection_id   UUID                                                REFERENCES mcp_connections ON DELETE SET NULL,
      organization_id UUID                                                NOT NULL REFERENCES organizations ON DELETE CASCADE,
      team_id         UUID                                                REFERENCES teams ON DELETE SET NULL,
      user_id         UUID                                                REFERENCES users ON DELETE SET NULL,
      client_name     TEXT                                                NOT NULL,
      tool            TEXT                                                NOT NULL,
      scope           TEXT                                                NOT NULL CHECK (scope IN ('read', 'write')),
      result          TEXT                                                NOT NULL
        CHECK (result IN ('success', 'error', 'denied', 'rate_limited')),
      error_code      TEXT,
      target_ids      TEXT[]                   DEFAULT ARRAY[]::TEXT[]    NOT NULL,
      duration_ms     INTEGER,
      created_at      TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_tool_calls_org_created_at
      ON mcp_tool_calls (organization_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_mcp_tool_calls_connection_created_at
      ON mcp_tool_calls (connection_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS mcp_idempotency_keys (
      id              UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      user_id         UUID                                                NOT NULL REFERENCES users ON DELETE CASCADE,
      tool            TEXT                                                NOT NULL,
      idempotency_key TEXT                                                NOT NULL,
      request_hash    TEXT                                                NOT NULL,
      response        JSONB,
      created_at      TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL,
      CONSTRAINT mcp_idempotency_keys_unique UNIQUE (user_id, tool, idempotency_key)
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_idempotency_keys_created_at
      ON mcp_idempotency_keys (created_at);
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS mcp_idempotency_keys;
    DROP TABLE IF EXISTS mcp_tool_calls;
    DROP TABLE IF EXISTS mcp_authorization_codes;
    DROP TABLE IF EXISTS mcp_connections;
    DROP TABLE IF EXISTS mcp_oauth_clients;
  `);
};
