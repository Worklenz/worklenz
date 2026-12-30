'use strict';
// Client Portal v2: General conversation per client, not tied to a project.
//
// Adds 'client' as a sixth context_type on client_portal_threads:
//   - project_id becomes nullable; NULL is allowed only when context_type = 'client'
//   - all context_*_id columns must be NULL for context_type = 'client'
//   - for all other context types, project_id remains required
//   - at most one General conversation per client (partial unique index on client_id)
//
// NOTE: `down` permanently deletes all General (context_type = 'client') conversations and their
// messages/reads/reactions (via ON DELETE CASCADE) before restoring NOT NULL on project_id and the
// previous constraints.

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
    ALTER TABLE client_portal_threads
        ALTER COLUMN project_id DROP NOT NULL;

    ALTER TABLE client_portal_threads DROP CONSTRAINT IF EXISTS client_portal_threads_context_type_check;
    ALTER TABLE client_portal_threads DROP CONSTRAINT IF EXISTS client_portal_threads_context_target_check;

    ALTER TABLE client_portal_threads
        ADD CONSTRAINT client_portal_threads_context_type_check
            CHECK (context_type IN ('project', 'task', 'file', 'approval', 'change_request', 'client')),
        ADD CONSTRAINT client_portal_threads_context_target_check
            CHECK (
                (context_type = 'client'         AND project_id IS NULL     AND context_task_id IS NULL     AND context_file_id IS NULL     AND context_approval_id IS NULL     AND context_change_request_id IS NULL)
             OR (context_type = 'project'        AND project_id IS NOT NULL AND context_task_id IS NULL     AND context_file_id IS NULL     AND context_approval_id IS NULL     AND context_change_request_id IS NULL)
             OR (context_type = 'task'           AND project_id IS NOT NULL AND context_task_id IS NOT NULL AND context_file_id IS NULL     AND context_approval_id IS NULL     AND context_change_request_id IS NULL)
             OR (context_type = 'file'           AND project_id IS NOT NULL AND context_task_id IS NULL     AND context_file_id IS NOT NULL AND context_approval_id IS NULL     AND context_change_request_id IS NULL)
             OR (context_type = 'approval'       AND project_id IS NOT NULL AND context_task_id IS NULL     AND context_file_id IS NULL     AND context_approval_id IS NOT NULL AND context_change_request_id IS NULL)
             OR (context_type = 'change_request' AND project_id IS NOT NULL AND context_task_id IS NULL     AND context_file_id IS NULL     AND context_approval_id IS NULL     AND context_change_request_id IS NOT NULL)
            );

    -- One General conversation per client.
    CREATE UNIQUE INDEX IF NOT EXISTS client_portal_threads_client_uindex
        ON client_portal_threads (client_id) WHERE context_type = 'client';

    COMMENT ON TABLE client_portal_threads IS
      'Client Portal v2 discussion threads: one per context (client General, project, task, file, approval or change_request). Hidden-from-client is derived, not stored.';
  `);
};

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
    DELETE FROM client_portal_threads WHERE context_type = 'client';

    DROP INDEX IF EXISTS client_portal_threads_client_uindex;
    ALTER TABLE client_portal_threads DROP CONSTRAINT IF EXISTS client_portal_threads_context_target_check;
    ALTER TABLE client_portal_threads DROP CONSTRAINT IF EXISTS client_portal_threads_context_type_check;

    ALTER TABLE client_portal_threads
        ALTER COLUMN project_id SET NOT NULL;

    ALTER TABLE client_portal_threads
        ADD CONSTRAINT client_portal_threads_context_type_check
            CHECK (context_type IN ('project', 'task', 'file', 'approval', 'change_request')),
        ADD CONSTRAINT client_portal_threads_context_target_check
            CHECK (
                (context_type = 'project'        AND context_task_id IS NULL     AND context_file_id IS NULL     AND context_approval_id IS NULL     AND context_change_request_id IS NULL)
             OR (context_type = 'task'           AND context_task_id IS NOT NULL AND context_file_id IS NULL     AND context_approval_id IS NULL     AND context_change_request_id IS NULL)
             OR (context_type = 'file'           AND context_task_id IS NULL     AND context_file_id IS NOT NULL AND context_approval_id IS NULL     AND context_change_request_id IS NULL)
             OR (context_type = 'approval'       AND context_task_id IS NULL     AND context_file_id IS NULL     AND context_approval_id IS NOT NULL AND context_change_request_id IS NULL)
             OR (context_type = 'change_request' AND context_task_id IS NULL     AND context_file_id IS NULL     AND context_approval_id IS NULL     AND context_change_request_id IS NOT NULL)
            );
  `);
};
