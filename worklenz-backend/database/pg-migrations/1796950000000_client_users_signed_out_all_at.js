'use strict';

/**
 * Tracks when a client user last clicked "Sign out all devices", so legacy tokens
 * issued before client_user_sessions existed (no sessionId claim) are refused too.
 */

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE client_users
    ADD COLUMN IF NOT EXISTS signed_out_all_at TIMESTAMPTZ;
`);

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => pgm.sql(`
  ALTER TABLE client_users
    DROP COLUMN IF EXISTS signed_out_all_at;
`);
