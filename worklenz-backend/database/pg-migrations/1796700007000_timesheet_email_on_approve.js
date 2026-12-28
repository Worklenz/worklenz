'use strict';

/**
 * Timesheet approvals, step S9: the "email members when a week is approved" switch. Off by default:
 * an approval is announced in the app only.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`ALTER TABLE timesheet_settings ADD COLUMN IF NOT EXISTS email_on_approve BOOLEAN NOT NULL DEFAULT FALSE;`);
};

exports.down = (pgm) => {
  pgm.sql(`ALTER TABLE timesheet_settings DROP COLUMN IF EXISTS email_on_approve;`);
};
