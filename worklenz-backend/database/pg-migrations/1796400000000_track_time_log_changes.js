'use strict';

/**
 * Lets a report say exactly what changed since a viewer last saw it. Each time log
 * row records the transaction that created and last wrote it, and removals (and
 * the old position of a moved entry) are kept, so both can be compared with the
 * database snapshot the earlier view was read from. Rows written before this
 * migration have no transaction and count as already seen.
 */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE task_work_log
    ADD COLUMN IF NOT EXISTS inserted_xid xid8,
    ADD COLUMN IF NOT EXISTS changed_xid xid8;

  CREATE TABLE IF NOT EXISTS task_work_log_removals (
    id           BIGSERIAL PRIMARY KEY,
    log_id       UUID NOT NULL,
    task_id      UUID NOT NULL,
    project_id   UUID NOT NULL,
    user_id      UUID NOT NULL,
    billable     BOOLEAN,
    task_name    TEXT,
    task_no      BIGINT,
    description  TEXT,
    created_at   TIMESTAMPTZ,
    inserted_xid xid8,
    removed_xid  xid8 NOT NULL DEFAULT pg_current_xact_id(),
    removed_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
  );

  CREATE INDEX IF NOT EXISTS task_work_log_removals_user_idx
    ON task_work_log_removals (user_id, created_at);
  CREATE INDEX IF NOT EXISTS task_work_log_removals_project_idx
    ON task_work_log_removals (project_id, created_at);
  CREATE INDEX IF NOT EXISTS task_work_log_removals_log_idx
    ON task_work_log_removals (log_id, id);

  CREATE OR REPLACE FUNCTION set_task_work_log_updated_at() RETURNS TRIGGER AS $$
  BEGIN
    NEW.updated_at = clock_timestamp();
    NEW.changed_xid = pg_current_xact_id();
    IF TG_OP = 'INSERT' THEN
      NEW.inserted_xid = NEW.changed_xid;
    ELSE
      NEW.inserted_xid = OLD.inserted_xid;
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;

  -- A deleted entry, or the place an entry was moved away from.
  CREATE OR REPLACE FUNCTION record_task_work_log_removal() RETURNS TRIGGER AS $$
  BEGIN
    INSERT INTO task_work_log_removals
      (log_id, task_id, project_id, user_id, billable, task_name, task_no, description, created_at, inserted_xid)
    SELECT OLD.id, OLD.task_id, t.project_id, OLD.user_id, t.billable, t.name, t.task_no, OLD.description,
           OLD.created_at, OLD.inserted_xid
      FROM tasks t
     WHERE t.id = OLD.task_id;
    RETURN NULL;
  END;
  $$ LANGUAGE plpgsql;

  CREATE OR REPLACE TRIGGER record_task_work_log_delete
    AFTER DELETE ON task_work_log
    FOR EACH ROW
    EXECUTE FUNCTION record_task_work_log_removal();

  -- Anything a report filters or searches on: an edit can take the entry out of it.
  CREATE OR REPLACE TRIGGER record_task_work_log_move
    AFTER UPDATE ON task_work_log
    FOR EACH ROW
    WHEN (OLD.created_at IS DISTINCT FROM NEW.created_at
          OR OLD.task_id IS DISTINCT FROM NEW.task_id
          OR OLD.user_id IS DISTINCT FROM NEW.user_id
          OR OLD.description IS DISTINCT FROM NEW.description)
    EXECUTE FUNCTION record_task_work_log_removal();

  -- Deleting a task takes its entries with it, after the task can no longer be read.
  CREATE OR REPLACE FUNCTION record_task_time_log_removals() RETURNS TRIGGER AS $$
  BEGIN
    -- Lets an edit still in flight commit first, so the copy holds where each entry ended up.
    PERFORM 1 FROM task_work_log WHERE task_id = OLD.id FOR UPDATE;

    INSERT INTO task_work_log_removals
      (log_id, task_id, project_id, user_id, billable, task_name, task_no, description, created_at, inserted_xid)
    SELECT l.id, l.task_id, OLD.project_id, l.user_id, OLD.billable, OLD.name, OLD.task_no, l.description,
           l.created_at, l.inserted_xid
      FROM task_work_log l
     WHERE l.task_id = OLD.id;
    RETURN OLD;
  END;
  $$ LANGUAGE plpgsql;

  CREATE OR REPLACE TRIGGER record_task_time_log_removals
    BEFORE DELETE ON tasks
    FOR EACH ROW
    EXECUTE FUNCTION record_task_time_log_removals();
`);

exports.down = () => {
  // Rolled back manually: the table holds the history reports compare against.
};
