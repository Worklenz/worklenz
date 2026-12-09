'use strict';
// Adds the 'task' category to audit_events.category (Admin Center > Security > Audit Log),
// ticket 1121: task created/updated/deleted and project file uploads now also land in the
// workspace Audit Log, mirrored from the per-task Activity Log and Projects > Files. See
// shared/audit-log-constants.ts (AUDIT_EVENT_CATEGORY.TASK) for the application-side taxonomy
// this CHECK constraint must stay in sync with.

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE audit_events
      DROP CONSTRAINT IF EXISTS audit_events_category_check;

    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_category_check
        CHECK (category IN ('access', 'user', 'permission', 'lifecycle', 'task'));

    COMMENT ON COLUMN audit_events.category IS
      'One of: access (Access & Authentication), user (User & Role Management), permission (Permission & Settings Changes), lifecycle (Project/Workspace Lifecycle), task (Task & File Activity).';
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`
    ALTER TABLE audit_events
      DROP CONSTRAINT IF EXISTS audit_events_category_check;

    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_category_check
        CHECK (category IN ('access', 'user', 'permission', 'lifecycle'));

    COMMENT ON COLUMN audit_events.category IS
      'One of: access (Access & Authentication), user (User & Role Management), permission (Permission & Settings Changes), lifecycle (Project/Workspace Lifecycle).';
  `);
};
