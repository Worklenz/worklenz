'use strict';

/**
 * Clients redesign, phase 1: the team member who looks after a client. Informational only; it grants
 * no permission. Removing the team member clears it.
 */

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS account_owner_id UUID
      REFERENCES team_members (id) ON DELETE SET NULL;

  CREATE INDEX IF NOT EXISTS idx_clients_account_owner_id
    ON clients (account_owner_id) WHERE account_owner_id IS NOT NULL;
`);

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => pgm.sql(`
  DROP INDEX IF EXISTS idx_clients_account_owner_id;
  ALTER TABLE clients DROP COLUMN IF EXISTS account_owner_id;
`);
