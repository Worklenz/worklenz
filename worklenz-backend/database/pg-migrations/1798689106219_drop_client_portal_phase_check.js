'use strict';

/**
 * A project's current phase in the Client Portal is one of the project's own phases, checked when it is saved
 * (saveProjectOverview). This check still allowed only the five fixed names of the first version, so saving any
 * other phase failed (#1343).
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async pgm => {
  pgm.sql(`
    ALTER TABLE project_client_settings
      DROP CONSTRAINT IF EXISTS project_client_settings_phase_check;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async pgm => {
  // NOT VALID: phases saved in the meantime stay as they are.
  pgm.sql(`
    ALTER TABLE project_client_settings
      ADD CONSTRAINT project_client_settings_phase_check
      CHECK (current_phase IS NULL OR current_phase IN ('Discovery', 'Design', 'Development', 'UAT', 'Deployment')) NOT VALID;
  `);
};
