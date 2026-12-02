'use strict';
/**
 * When deleting a task status, move its tasks to another status under the
 * SAME category (never cross-category / never leave tasks behind).
 * Still enforces: at least one status must remain in each category.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
CREATE OR REPLACE FUNCTION move_tasks_and_delete_status(_body json) RETURNS void
    LANGUAGE plpgsql
AS
$$
DECLARE
    _status_id            UUID;
    _project_id           UUID;
    _category_id          UUID;
    _replacing_status_id  UUID;
BEGIN
    _status_id = (_body ->> 'id')::UUID;
    _project_id = (_body ->> 'project_id')::UUID;

    SELECT category_id
    FROM task_statuses
    WHERE id = _status_id
      AND project_id = _project_id
    INTO _category_id;

    IF _category_id IS NULL
    THEN
        RAISE 'ERROR_STATUS_NOT_FOUND';
    END IF;

    -- Keep at least one status under each category
    IF ((SELECT COUNT(*)
         FROM task_statuses
         WHERE category_id = _category_id
           AND project_id = _project_id) < 2)
    THEN
        RAISE 'ERROR_ONE_SHOULD_EXISTS';
    END IF;

    -- Prefer an explicit replacement, but only if it stays in the same category
    IF (is_null_or_empty(_body ->> 'replacing_status') IS FALSE)
    THEN
        SELECT id
        FROM task_statuses
        WHERE id = (_body ->> 'replacing_status')::UUID
          AND project_id = _project_id
          AND category_id = _category_id
          AND id <> _status_id
        INTO _replacing_status_id;
    END IF;

    -- Fallback: another status under the same category
    IF _replacing_status_id IS NULL
    THEN
        SELECT id
        FROM task_statuses
        WHERE project_id = _project_id
          AND category_id = _category_id
          AND id <> _status_id
        ORDER BY sort_order ASC NULLS LAST, name ASC
        LIMIT 1
        INTO _replacing_status_id;
    END IF;

    IF _replacing_status_id IS NULL
    THEN
        RAISE 'ERROR_ONE_SHOULD_EXISTS';
    END IF;

    -- Move tasks to the same-category replacement before deleting the status
    UPDATE tasks
    SET status_id = _replacing_status_id
    WHERE project_id = _project_id
      AND status_id = _status_id;

    DELETE FROM task_statuses WHERE id = _status_id AND project_id = _project_id;
END
$$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
CREATE OR REPLACE FUNCTION move_tasks_and_delete_status(_body json) RETURNS void
    LANGUAGE plpgsql
AS
$$
DECLARE
    _status_id   UUID;
    _category_id UUID;
BEGIN
    _status_id = (_body ->> 'id')::UUID;
    SELECT category_id FROM task_statuses WHERE id = _status_id INTO _category_id;

    IF (is_null_or_empty(_body ->> 'replacing_status') IS FALSE)
    THEN
        UPDATE tasks
        SET status_id = (_body ->> 'replacing_status')::UUID
        WHERE project_id = (_body ->> 'project_id')::UUID
          AND status_id = _status_id;
    END IF;

    IF ((SELECT COUNT(*)
         FROM task_statuses
         WHERE category_id = _category_id
           AND project_id = (_body ->> 'project_id')::UUID) < 2)
    THEN
        RAISE 'ERROR_ONE_SHOULD_EXISTS';
    END IF;

    DELETE FROM task_statuses WHERE id = _status_id AND project_id = (_body ->> 'project_id')::UUID;
END
$$;
  `);
};
