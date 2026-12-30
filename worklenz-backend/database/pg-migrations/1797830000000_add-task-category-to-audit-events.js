'use strict';
// Adds the 'task' category to audit_events.category (Admin Center > Security > Audit Log),
// ticket 1121: task created/updated/deleted and project file uploads now also land in the
// workspace Audit Log, mirrored from the per-task Activity Log and Projects > Files. See
// shared/audit-log-constants.ts (AUDIT_EVENT_CATEGORY.TASK) for the application-side taxonomy
// this CHECK constraint must stay in sync with.
//
// 'tasks' (plural) is also allowed here, purely for backward compatibility: an earlier
// iteration of this same ticket briefly wrote rows with category = 'tasks' before the taxonomy
// was finalized as 'task' (singular). audit_events is append-only (see
// 1791193625587_create-audit-events-table.js) - those historical rows can never be
// renamed or deleted, so the constraint must keep admitting the old value forever. The
// application only ever writes 'task' going forward; nothing emits 'tasks' anymore.

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE audit_events
      DROP CONSTRAINT IF EXISTS audit_events_category_check;

    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_category_check
        CHECK (category IN ('access', 'user', 'permission', 'lifecycle', 'task', 'tasks'));

    COMMENT ON COLUMN audit_events.category IS
      'One of: access (Access & Authentication), user (User & Role Management), permission (Permission & Settings Changes), lifecycle (Project/Workspace Lifecycle), task (Task & File Activity). ''tasks'' is a retired legacy alias of ''task'', kept only because pre-existing rows on the append-only table use it.';
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`
    ALTER TABLE audit_events
      DROP CONSTRAINT IF EXISTS audit_events_category_check;

    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM audit_events WHERE category IN ('task', 'tasks')
      ) THEN
        ALTER TABLE audit_events
          ADD CONSTRAINT audit_events_category_check
            CHECK (category IN ('access', 'user', 'permission', 'lifecycle', 'task', 'tasks'));

        COMMENT ON COLUMN audit_events.category IS
          'Task audit categories are retained because audit_events is append-only.';
      ELSE
        ALTER TABLE audit_events
          ADD CONSTRAINT audit_events_category_check
            CHECK (category IN ('access', 'user', 'permission', 'lifecycle'));

        COMMENT ON COLUMN audit_events.category IS
          'One of: access (Access & Authentication), user (User & Role Management), permission (Permission & Settings Changes), lifecycle (Project/Workspace Lifecycle).';
      END IF;
    END $$;
  `);
};
