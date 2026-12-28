'use strict';

/**
 * Timesheet approvals, step S6: structured facts about an event, such as { "short": true } on an
 * approval of a short week. `comment` stays what a person wrote and is shown as written.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`ALTER TABLE timesheet_events ADD COLUMN IF NOT EXISTS metadata JSONB;`);
};

exports.down = (pgm) => {
  pgm.sql(`ALTER TABLE timesheet_events DROP COLUMN IF EXISTS metadata;`);
};
