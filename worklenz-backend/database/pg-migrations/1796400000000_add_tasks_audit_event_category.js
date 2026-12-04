'use strict';

/**
 * Extends audit_events.category to include 'tasks' for Admin Center > Security >
 * Audit Log task create/update/delete and related project file upload events.
 */

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE audit_events
      DROP CONSTRAINT IF EXISTS audit_events_category_check;

    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_category_check
        CHECK (category IN ('access', 'user', 'permission', 'lifecycle', 'tasks'));

    COMMENT ON COLUMN audit_events.category IS
      'One of: access (Access & Authentication), user (User & Role Management), permission (Permission & Settings Changes), lifecycle (Project/Workspace Lifecycle), tasks (Tasks & Project Files).';
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`
    DELETE FROM audit_events WHERE category = 'tasks';

    ALTER TABLE audit_events
      DROP CONSTRAINT IF EXISTS audit_events_category_check;

    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_category_check
        CHECK (category IN ('access', 'user', 'permission', 'lifecycle'));

    COMMENT ON COLUMN audit_events.category IS
      'One of: access (Access & Authentication), user (User & Role Management), permission (Permission & Settings Changes), lifecycle (Project/Workspace Lifecycle).';
  `);
};
