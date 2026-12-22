'use strict';

/**
 * Time-off approval: remember which task assignment a resolution created.
 *
 * Cancelling a leave removes the members a partial reassign added. Matching on (task, member) alone
 * cannot tell that assignment from one a project editor removed and made again later. The creation
 * time of the assignment row identifies it. Rows resolved before this column existed stay NULL and
 * are never removed automatically.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`ALTER TABLE time_off_task_resolutions ADD COLUMN IF NOT EXISTS assignment_created_at TIMESTAMPTZ;`);
};

exports.down = (pgm) => {
  pgm.sql(`ALTER TABLE time_off_task_resolutions DROP COLUMN IF EXISTS assignment_created_at;`);
};
