'use strict';

/**
 * Which sections of a shared project clients see: progress and milestones, tasks, files. The workspace sets the
 * default, and each client can differ from it (also for invoices, which already had a workspace switch).
 *
 * A section that is off hides its items whatever their own visibility. One that is on shows only the items marked
 * Client Visible, so these columns never share anything by themselves. Existing workspaces start with all on,
 * which is what clients see today.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async pgm => {
  pgm.sql(`
    ALTER TABLE client_portal_settings
      ADD COLUMN IF NOT EXISTS show_progress BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS show_tasks    BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS show_files    BOOLEAN NOT NULL DEFAULT TRUE;

    CREATE TABLE IF NOT EXISTS client_portal_client_settings (
      id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      team_id       UUID NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
      client_id     UUID NOT NULL UNIQUE REFERENCES clients (id) ON DELETE CASCADE,
      show_progress BOOLEAN,
      show_tasks    BOOLEAN,
      show_files    BOOLEAN,
      show_invoices BOOLEAN,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    COMMENT ON TABLE client_portal_client_settings IS
      'What one client sees in the portal where it differs from client_portal_settings. NULL follows the workspace.';
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async pgm => {
  pgm.sql(`
    DROP TABLE IF EXISTS client_portal_client_settings;

    ALTER TABLE client_portal_settings
      DROP COLUMN IF EXISTS show_progress,
      DROP COLUMN IF EXISTS show_tasks,
      DROP COLUMN IF EXISTS show_files;
  `);
};
