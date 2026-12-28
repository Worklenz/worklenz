'use strict';

/**
 * A client message stays in the team's Inbox until someone replies or marks the conversation as done.
 * inbox_done_at is the time of the newest client message that was marked, so a later one brings the
 * conversation back. It is shared by the whole team, unlike the per-person read markers.
 */

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE client_portal_threads
    ADD COLUMN IF NOT EXISTS inbox_done_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS inbox_done_by UUID REFERENCES users (id) ON DELETE SET NULL;

  -- Old conversations somebody already read had left the Inbox. Keep them out of it.
  UPDATE client_portal_threads th
     SET inbox_done_at = lm.created_at
    FROM (
      SELECT DISTINCT ON (m.thread_id) m.thread_id, m.author_side, m.created_at
        FROM client_portal_thread_messages m
       WHERE m.visibility = 'client' AND m.deleted_at IS NULL
       ORDER BY m.thread_id, m.created_at DESC, m.id DESC
    ) lm
   WHERE lm.thread_id = th.id
     AND th.inbox_done_at IS NULL
     AND lm.author_side = 'client'
     AND lm.created_at < NOW() - INTERVAL '30 days'
     AND EXISTS (
       SELECT 1 FROM client_portal_thread_reads r
        WHERE r.thread_id = th.id AND r.last_read_at >= lm.created_at
     );
`);

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => pgm.sql(`
  ALTER TABLE client_portal_threads
    DROP COLUMN IF EXISTS inbox_done_by,
    DROP COLUMN IF EXISTS inbox_done_at;
`);
