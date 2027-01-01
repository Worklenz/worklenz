'use strict';

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

    -- Personal API keys for the public /v1 API. Raw keys are shown once and never stored;
    -- only SHA-256 hashes (key_hash) and a short non-secret display prefix are persisted.
    CREATE TABLE IF NOT EXISTS api_keys (
      id              UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      team_id         UUID                                                NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      organization_id UUID                                                NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id         UUID                                                NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name            TEXT                                                NOT NULL
        CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
      key_prefix      VARCHAR(20)                                         NOT NULL,
      key_hash        TEXT                                                NOT NULL UNIQUE,
      scopes          TEXT[]                                              NOT NULL
        CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['read', 'write']::TEXT[]),
      expires_at      TIMESTAMP WITH TIME ZONE,
      last_used_at    TIMESTAMP WITH TIME ZONE,
      revoked_at      TIMESTAMP WITH TIME ZONE,
      revoked_by      UUID                                                REFERENCES users(id) ON DELETE SET NULL,
      created_at      TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL,
      updated_at      TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_api_keys_team_active
      ON api_keys (team_id, created_at DESC)
      WHERE revoked_at IS NULL;

    CREATE INDEX IF NOT EXISTS idx_api_keys_user_team
      ON api_keys (user_id, team_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_api_keys_org_active
      ON api_keys (organization_id)
      WHERE revoked_at IS NULL;

    -- One row per /v1 request. Never stores request/response bodies or query values.
    CREATE TABLE IF NOT EXISTS public_api_usage_logs (
      id              UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      api_key_id      UUID                                                REFERENCES api_keys(id) ON DELETE SET NULL,
      organization_id UUID                                                NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      team_id         UUID                                                REFERENCES teams(id) ON DELETE SET NULL,
      user_id         UUID                                                REFERENCES users(id) ON DELETE SET NULL,
      method          VARCHAR(10)                                         NOT NULL,
      endpoint        TEXT                                                NOT NULL,
      status_code     INTEGER                                             NOT NULL,
      duration_ms     INTEGER,
      request_id      TEXT,
      created_at      TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_public_api_usage_logs_key_created_at
      ON public_api_usage_logs (api_key_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_public_api_usage_logs_org_created_at
      ON public_api_usage_logs (organization_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_public_api_usage_logs_created_at
      ON public_api_usage_logs (created_at);

    -- Fixed-window rate limit counters updated via single atomic upsert across servers.
    CREATE TABLE IF NOT EXISTS public_api_rate_counters (
      id           UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      bucket_key   TEXT                                                NOT NULL,
      window_start TIMESTAMP WITH TIME ZONE                            NOT NULL,
      expires_at   TIMESTAMP WITH TIME ZONE                            NOT NULL,
      count        INTEGER                  DEFAULT 1                  NOT NULL
        CHECK (count >= 0),
      CONSTRAINT public_api_rate_counters_unique UNIQUE (bucket_key, window_start)
    );

    CREATE INDEX IF NOT EXISTS idx_public_api_rate_counters_expires_at
      ON public_api_rate_counters (expires_at);

    -- Idempotency records for POST requests on /v1 (24-hour retention).
    CREATE TABLE IF NOT EXISTS public_api_idempotency_keys (
      id              UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      team_id         UUID                                                NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      user_id         UUID                                                NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      api_key_id      UUID                                                REFERENCES api_keys(id) ON DELETE SET NULL,
      method          VARCHAR(10)                                         NOT NULL,
      endpoint        TEXT                                                NOT NULL,
      idempotency_key TEXT                                                NOT NULL,
      request_hash    TEXT                                                NOT NULL,
      status_code     INTEGER,
      response_body   JSONB,
      created_at      TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL,
      expires_at      TIMESTAMP WITH TIME ZONE DEFAULT (CURRENT_TIMESTAMP + INTERVAL '24 hours') NOT NULL,
      CONSTRAINT public_api_idempotency_keys_unique UNIQUE (team_id, user_id, method, endpoint, idempotency_key)
    );

    CREATE INDEX IF NOT EXISTS idx_public_api_idempotency_keys_expires_at
      ON public_api_idempotency_keys (expires_at);

    -- The API may connect as worklenz_client, whose table grants
    -- (database/sql/5_database_user.sql) only cover tables that existed when they ran.
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'worklenz_client') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE
          ON TABLE api_keys, public_api_usage_logs, public_api_rate_counters, public_api_idempotency_keys
          TO worklenz_client;
      END IF;
    END
    $$;
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS public_api_idempotency_keys;
    DROP TABLE IF EXISTS public_api_rate_counters;
    DROP TABLE IF EXISTS public_api_usage_logs;
    DROP TABLE IF EXISTS api_keys;
  `);
};
