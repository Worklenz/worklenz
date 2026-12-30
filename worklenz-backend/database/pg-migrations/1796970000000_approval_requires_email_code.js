'use strict';

/**
 * Per approval: only someone signed in with an email code can decide it, not a session from a shared link.
 * Off by default, so approvals from shared links keep working.
 */

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE client_portal_approvals
    ADD COLUMN IF NOT EXISTS requires_email_code BOOLEAN NOT NULL DEFAULT FALSE;
`);

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => pgm.sql(`
  ALTER TABLE client_portal_approvals DROP COLUMN IF EXISTS requires_email_code;
`);
