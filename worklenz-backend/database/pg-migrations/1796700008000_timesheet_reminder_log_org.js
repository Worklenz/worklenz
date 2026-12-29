'use strict';

/**
 * Timesheet approvals, step S11: reminders are deduplicated per organization. The table already has
 * organization_id (S1); without it in the unique key, a person in two organizations would get the
 * reminder of only one of them for the same week.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
ALTER TABLE timesheet_reminder_log DROP CONSTRAINT IF EXISTS timesheet_reminder_log_unique;
ALTER TABLE timesheet_reminder_log
    ADD CONSTRAINT timesheet_reminder_log_unique UNIQUE (organization_id, kind, recipient_user_id, week_start);
`);
};

exports.down = (pgm) => {
  // The older key allows one row per person and week: keep the first send of each.
  pgm.sql(`
DELETE FROM timesheet_reminder_log a
 USING timesheet_reminder_log b
 WHERE a.kind = b.kind AND a.recipient_user_id = b.recipient_user_id AND a.week_start = b.week_start
   AND (a.sent_at, a.id) > (b.sent_at, b.id);
ALTER TABLE timesheet_reminder_log DROP CONSTRAINT IF EXISTS timesheet_reminder_log_unique;
ALTER TABLE timesheet_reminder_log
    ADD CONSTRAINT timesheet_reminder_log_unique UNIQUE (kind, recipient_user_id, week_start);
`);
};
