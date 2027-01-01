'use strict';

/**
 * task_work_log.created_at holds the day the work was done, which a person can pick. recorded_at is
 * when the row was added, so "new time logs" can be read in order even when they are backdated.
 * Existing rows stay NULL and fall back to their work date. Setting the default separately keeps them that
 * way and avoids rewriting the table.
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE task_work_log ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE task_work_log ALTER COLUMN recorded_at SET DEFAULT CURRENT_TIMESTAMP;
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`ALTER TABLE task_work_log DROP COLUMN IF EXISTS recorded_at;`);
};
