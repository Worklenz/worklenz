'use strict';

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    -- Capacity held by calls that were admitted but are not yet in mcp_tool_calls.
    CREATE TABLE IF NOT EXISTS mcp_rate_reservations (
      id              UUID                     DEFAULT uuid_generate_v4() PRIMARY KEY,
      organization_id UUID                                                NOT NULL REFERENCES organizations ON DELETE CASCADE,
      connection_id   UUID                                                NOT NULL REFERENCES mcp_connections ON DELETE CASCADE,
      scope           TEXT                                                NOT NULL CHECK (scope IN ('read', 'write')),
      calls           INTEGER                                             NOT NULL CHECK (calls > 0),
      created_at      TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_rate_reservations_org_created_at
      ON mcp_rate_reservations (organization_id, created_at);
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql('DROP TABLE IF EXISTS mcp_rate_reservations;');
};
