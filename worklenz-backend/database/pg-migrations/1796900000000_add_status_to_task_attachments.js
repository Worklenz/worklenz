'use strict';

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
-- Add upload status to task_attachments to support the async presigned-URL upload flow.
--
-- 'pending' = presign issued, browser has not finished uploading yet
-- 'active'  = upload confirmed, attachment is visible in the UI
--
-- Existing rows (and other synchronous inserters) default to 'active'
-- so they remain fully visible with no data loss.

ALTER TABLE task_attachments
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'task_attachments_status_check'
      AND conrelid = 'task_attachments'::regclass
  ) THEN
    ALTER TABLE task_attachments
      ADD CONSTRAINT task_attachments_status_check
        CHECK (status IN ('pending', 'active'));
  END IF;
END
$$;

-- Partial index so cleanup and confirm queries can efficiently target pending records
CREATE INDEX IF NOT EXISTS idx_task_attachments_status
  ON task_attachments(status)
  WHERE status = 'pending';
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
DROP INDEX IF EXISTS idx_task_attachments_status;

ALTER TABLE task_attachments
  DROP CONSTRAINT IF EXISTS task_attachments_status_check;

ALTER TABLE task_attachments
  DROP COLUMN IF EXISTS status;
  `);
};
