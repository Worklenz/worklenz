'use strict';

/**
 * Timesheet approvals, step S4: allow the 'resubmitted' event.
 *
 * S1 listed the event actions without 'resubmitted'. A week that was rejected and is submitted again
 * writes 'resubmitted', so approvers can tell the first submission from a later one. The inline CHECK
 * from S1 is replaced by a named one; existing rows all satisfy the wider list.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

const ACTIONS_UP = `'submitted', 'resubmitted', 'recalled', 'approved', 'rejected', 'reopened', 'reminded',
                     'auto_approved', 'approver_added', 'approver_removed', 'logs_deleted'`;
const ACTIONS_DOWN = `'submitted', 'recalled', 'approved', 'rejected', 'reopened', 'reminded',
                     'auto_approved', 'approver_added', 'approver_removed', 'logs_deleted'`;

const replaceConstraint = (actions) => `
DO $$
DECLARE existing TEXT;
BEGIN
    FOR existing IN
        SELECT c.conname FROM pg_constraint c
          JOIN pg_class r ON r.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = r.relnamespace
         WHERE r.relname = 'timesheet_events' AND n.nspname = current_schema()
           AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%action%'
    LOOP
        EXECUTE format('ALTER TABLE timesheet_events DROP CONSTRAINT %I', existing);
    END LOOP;
    ALTER TABLE timesheet_events ADD CONSTRAINT timesheet_events_action_check CHECK (action IN (${actions}));
END $$;
`;

exports.up = (pgm) => {
  pgm.sql(replaceConstraint(ACTIONS_UP));
};

exports.down = (pgm) => {
  // Rows written with 'resubmitted' would violate the narrower list, so fold them into 'submitted' first.
  pgm.sql(`UPDATE timesheet_events SET action = 'submitted' WHERE action = 'resubmitted';`);
  pgm.sql(replaceConstraint(ACTIONS_DOWN));
};
