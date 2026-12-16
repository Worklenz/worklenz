'use strict';

/**
 * Time-off approval, step 3/3: drop the DEFAULT on member_time_off.status.
 *
 * 1796700000000_time_off_approval kept DEFAULT 'approved' so that instances still running the
 * old code (which insert without a status) behave as before during a rolling deploy.
 *
 * DO NOT RUN THIS until every instance runs the code that sets `status` explicitly on insert
 * (createTimeOff in time-off-controller.ts). An old instance inserting without a status after
 * this migration fails with a NOT NULL violation. With the default gone, a future insert that
 * forgets `status` fails loudly instead of silently becoming approved leave.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`ALTER TABLE member_time_off ALTER COLUMN status DROP DEFAULT;`);
};

exports.down = (pgm) => {
  pgm.sql(`ALTER TABLE member_time_off ALTER COLUMN status SET DEFAULT 'approved';`);
};
