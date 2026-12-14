"use strict";

/**
 * Migration: Capture additional task properties on recurring templates and
 * include assigned_by so generated occurrences can inherit assignees/labels/
 * phase/estimation and related config from the original task.
 * Date: 2026-12-04
 *
 * Note: Do not wrap in BEGIN/COMMIT — node-pg-migrate already runs each
 * migration inside a transaction so schema + migration history stay atomic.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
ALTER TABLE task_recurring_templates
  ADD COLUMN IF NOT EXISTS phase_id UUID,
  ADD COLUMN IF NOT EXISTS total_minutes NUMERIC DEFAULT 0,
  ADD COLUMN IF NOT EXISTS billable BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS due_time TIME,
  ADD COLUMN IF NOT EXISTS issue_type TEXT,
  ADD COLUMN IF NOT EXISTS epic_id UUID,
  ADD COLUMN IF NOT EXISTS story_points DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS weight NUMERIC,
  ADD COLUMN IF NOT EXISTS fixed_cost NUMERIC,
  ADD COLUMN IF NOT EXISTS progress_mode TEXT;

-- Backfill newly added columns + assignees.assigned_by from the live original task.
-- duration_days is intentionally left untouched: that column already existed and
-- mutating it here would not be safely reversible in down.
UPDATE task_recurring_templates trt
SET
  phase_id = src.phase_id,
  total_minutes = src.total_minutes,
  billable = src.billable,
  due_time = src.due_time,
  issue_type = src.issue_type,
  epic_id = src.epic_id,
  story_points = src.story_points,
  weight = src.weight,
  fixed_cost = src.fixed_cost,
  progress_mode = src.progress_mode,
  -- Preserve existing template assignee arrays so rollback remains lossless;
  -- only enrich existing entries with assigned_by from tasks_assignees.
  assignees = CASE
    WHEN trt.assignees IS NOT NULL AND JSONB_TYPEOF(trt.assignees) = 'array' THEN
      COALESCE(
        (
          SELECT JSONB_AGG(
            CASE
              WHEN tas.assigned_by IS NOT NULL
                THEN elem || JSONB_BUILD_OBJECT('assigned_by', tas.assigned_by)
              ELSE elem
            END
          )
          FROM JSONB_ARRAY_ELEMENTS(trt.assignees) AS elem
          LEFT JOIN tasks_assignees tas
            ON tas.task_id = trt.task_id
           AND tas.team_member_id::TEXT = elem->>'team_member_id'
        ),
        '[]'::JSONB
      )
    ELSE trt.assignees
  END
FROM (
  SELECT
    t.id AS task_id,
    (SELECT phase_id FROM task_phase WHERE task_id = t.id LIMIT 1) AS phase_id,
    t.total_minutes,
    t.billable,
    t.due_time,
    t.issue_type,
    t.epic_id,
    t.story_points,
    t.weight,
    t.fixed_cost,
    t.progress_mode
  FROM tasks t
) src
WHERE trt.task_id = src.task_id;

CREATE OR REPLACE FUNCTION create_recurring_task_template(p_task_id uuid, p_schedule_id uuid) RETURNS uuid
    LANGUAGE plpgsql
AS
$$
DECLARE
    v_new_id UUID;
BEGIN
    INSERT INTO task_recurring_templates (
        id,
        task_id,
        schedule_id,
        name,
        description,
        end_date,
        priority_id,
        project_id,
        reporter_id,
        status_id,
        assignees,
        labels,
        duration_days,
        phase_id,
        total_minutes,
        billable,
        due_time,
        issue_type,
        epic_id,
        story_points,
        weight,
        fixed_cost,
        progress_mode
    )
    SELECT
        uuid_generate_v4(),
        t.id AS task_id,
        p_schedule_id,
        t.name,
        t.description,
        t.end_date,
        t.priority_id,
        t.project_id,
        t.reporter_id,
        t.status_id,
        COALESCE(
            (
              SELECT JSONB_AGG(
                JSONB_BUILD_OBJECT(
                  'project_member_id', tas.project_member_id,
                  'team_member_id', tas.team_member_id,
                  'assigned_by', tas.assigned_by
                )
              )
              FROM tasks_assignees tas
              WHERE tas.task_id = t.id
            ),
            '[]'::JSONB
        ) AS assignees,
        COALESCE(
            (
              SELECT JSONB_AGG(JSONB_BUILD_OBJECT('label_id', tla.label_id))
              FROM task_labels tla
              WHERE tla.task_id = t.id
            ),
            '[]'::JSONB
        ) AS labels,
        CASE
            WHEN t.start_date IS NOT NULL AND t.end_date IS NOT NULL
            THEN (t.end_date::DATE - t.start_date::DATE)
            ELSE NULL
        END AS duration_days,
        (SELECT phase_id FROM task_phase WHERE task_id = t.id LIMIT 1) AS phase_id,
        t.total_minutes,
        t.billable,
        t.due_time,
        t.issue_type,
        t.epic_id,
        t.story_points,
        t.weight,
        t.fixed_cost,
        t.progress_mode
    FROM tasks t
    WHERE t.id = p_task_id
    RETURNING id INTO v_new_id;

    RETURN v_new_id;
END;
$$;

CREATE OR REPLACE FUNCTION create_quick_task(_body json) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _task_id                      UUID;
    _parent_task                  UUID;
    _status_id                    UUID;
    _priority_id                  UUID;
    _start_date                   TIMESTAMP;
    _end_date                     TIMESTAMP;
    _schedule_id                  UUID;
    _description                  TEXT;
    _next_sort_order              INTEGER;
    _auto_assign_task_creator     BOOLEAN;
    _auto_assign_subtask_phase    BOOLEAN;
    _parent_phase_id              UUID;
    _reporter_id                  UUID;
    _project_id                   UUID;
    _team_id                      UUID;
    _team_member_id               UUID;
    _is_admin                     BOOLEAN;
    _phase_id_to_assign           UUID;
    _skip_auto_assign             BOOLEAN;
BEGIN
    _reporter_id      = (_body ->> 'reporter_id')::UUID;
    _project_id       = (_body ->> 'project_id')::UUID;
    _parent_task      = (_body ->> 'parent_task_id')::UUID;
    _schedule_id      = (_body ->> 'schedule_id')::UUID;
    _description      = (_body ->> 'description')::TEXT;
    _skip_auto_assign = COALESCE((_body ->> 'skip_auto_assign')::BOOLEAN, FALSE);

    IF _parent_task IS NOT NULL THEN
        SELECT p.auto_assign_subtask_phase, tp.phase_id
        INTO _auto_assign_subtask_phase, _parent_phase_id
        FROM projects p
        LEFT JOIN task_phase tp ON tp.task_id = _parent_task
        WHERE p.id = _project_id;
    END IF;

    IF (_body ->> 'phase_id')::UUID IS NOT NULL THEN
        _phase_id_to_assign := (_body ->> 'phase_id')::UUID;
    ELSIF _auto_assign_subtask_phase IS TRUE AND _parent_phase_id IS NOT NULL THEN
        _phase_id_to_assign := _parent_phase_id;
    ELSE
        _phase_id_to_assign := NULL;
    END IF;

    _status_id := COALESCE(
        (_body ->> 'status_id')::UUID,
        (SELECT id
         FROM task_statuses
         WHERE project_id = _project_id
           AND category_id IN (SELECT id FROM sys_task_status_categories WHERE is_todo IS TRUE)
         LIMIT 1)
    );
    _priority_id := COALESCE((_body ->> 'priority_id')::UUID, (SELECT id FROM task_priorities WHERE value = 1));
    _start_date  := (_body ->> 'start_date')::TIMESTAMP;
    _end_date    := (_body ->> 'end_date')::TIMESTAMP;

    SELECT COALESCE(MAX(GREATEST(
        COALESCE(sort_order, 0),
        COALESCE(roadmap_sort_order, 0),
        COALESCE(status_sort_order, 0),
        COALESCE(priority_sort_order, 0),
        COALESCE(phase_sort_order, 0),
        COALESCE(member_sort_order, 0)
    )) + 1, 0)
    INTO _next_sort_order
    FROM tasks
    WHERE project_id = _project_id;

    INSERT INTO tasks (
        name,
        priority_id,
        project_id,
        reporter_id,
        status_id,
        parent_task_id,
        sort_order,
        roadmap_sort_order,
        status_sort_order,
        priority_sort_order,
        phase_sort_order,
        member_sort_order,
        start_date,
        end_date,
        schedule_id,
        description
    )
    VALUES (
        SUBSTRING(TRIM((_body ->> 'name')::TEXT), 1, 250),
        _priority_id,
        _project_id,
        _reporter_id,
        _status_id,
        _parent_task,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _start_date,
        _end_date,
        _schedule_id,
        _description
    )
    RETURNING id INTO _task_id;

    PERFORM handle_on_task_phase_change(_task_id, _phase_id_to_assign);

    SELECT auto_assign_task_creator, team_id
    INTO _auto_assign_task_creator, _team_id
    FROM projects
    WHERE id = _project_id;

    IF _auto_assign_task_creator IS TRUE AND _skip_auto_assign IS FALSE THEN
        SELECT tm.id, (r.admin_role OR r.owner)
        INTO _team_member_id, _is_admin
        FROM team_members tm
        INNER JOIN roles r ON tm.role_id = r.id
        WHERE tm.user_id = _reporter_id
          AND tm.team_id = _team_id;

        IF _team_member_id IS NOT NULL THEN
            IF NOT EXISTS (
                SELECT 1 FROM project_members
                WHERE project_id = _project_id
                  AND team_member_id = _team_member_id
            ) THEN
                IF _is_admin IS TRUE THEN
                    PERFORM create_task_assignee(_team_member_id, _project_id, _task_id, _reporter_id);
                END IF;
            ELSE
                PERFORM create_task_assignee(_team_member_id, _project_id, _task_id, _reporter_id);
            END IF;
        END IF;
    END IF;

    RETURN get_single_task(_task_id);
END;
$$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
-- Reverse assignees backfill: strip assigned_by so the prior template shape is restored
UPDATE task_recurring_templates
SET assignees = COALESCE(
  (
    SELECT JSONB_AGG(
      JSONB_BUILD_OBJECT(
        'project_member_id', elem->>'project_member_id',
        'team_member_id', elem->>'team_member_id'
      )
    )
    FROM JSONB_ARRAY_ELEMENTS(COALESCE(assignees, '[]'::JSONB)) AS elem
  ),
  '[]'::JSONB
)
WHERE assignees IS NOT NULL
  AND JSONB_TYPEOF(assignees) = 'array';

ALTER TABLE task_recurring_templates
  DROP COLUMN IF EXISTS phase_id,
  DROP COLUMN IF EXISTS total_minutes,
  DROP COLUMN IF EXISTS billable,
  DROP COLUMN IF EXISTS due_time,
  DROP COLUMN IF EXISTS issue_type,
  DROP COLUMN IF EXISTS epic_id,
  DROP COLUMN IF EXISTS story_points,
  DROP COLUMN IF EXISTS weight,
  DROP COLUMN IF EXISTS fixed_cost,
  DROP COLUMN IF EXISTS progress_mode;

-- Restore prior template capture (without the newly inherited fields / assigned_by)
CREATE OR REPLACE FUNCTION create_recurring_task_template(p_task_id uuid, p_schedule_id uuid) RETURNS uuid
    LANGUAGE plpgsql
AS
$$
DECLARE
    v_new_id UUID;
BEGIN
    INSERT INTO task_recurring_templates (
        id,
        task_id,
        schedule_id,
        name,
        description,
        end_date,
        priority_id,
        project_id,
        reporter_id,
        status_id,
        assignees,
        labels,
        duration_days
    )
    SELECT
        uuid_generate_v4(),
        t.id AS task_id,
        p_schedule_id,
        t.name,
        t.description,
        t.end_date,
        t.priority_id,
        t.project_id,
        t.reporter_id,
        t.status_id,
        COALESCE(
            (SELECT JSONB_AGG(JSONB_BUILD_OBJECT('project_member_id', tas.project_member_id, 'team_member_id', tas.team_member_id))
             FROM tasks_assignees tas
             WHERE tas.task_id = t.id),
            '[]'::JSONB
        ) AS assignees,
        COALESCE(
            (SELECT JSONB_AGG(JSONB_BUILD_OBJECT('label_id', tla.label_id))
             FROM task_labels tla
             WHERE tla.task_id = t.id),
            '[]'::JSONB
        ) AS labels,
        CASE
            WHEN t.start_date IS NOT NULL AND t.end_date IS NOT NULL
            THEN (t.end_date::DATE - t.start_date::DATE)
            ELSE NULL
        END AS duration_days
    FROM tasks t
    WHERE t.id = p_task_id
    RETURNING id INTO v_new_id;

    RETURN v_new_id;
END;
$$;

CREATE OR REPLACE FUNCTION create_quick_task(_body json) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _task_id                      UUID;
    _parent_task                  UUID;
    _status_id                    UUID;
    _priority_id                  UUID;
    _start_date                   TIMESTAMP;
    _end_date                     TIMESTAMP;
    _schedule_id                  UUID;
    _description                  TEXT;
    _next_sort_order              INTEGER;
    _auto_assign_task_creator     BOOLEAN;
    _auto_assign_subtask_phase    BOOLEAN;
    _parent_phase_id              UUID;
    _reporter_id                  UUID;
    _project_id                   UUID;
    _team_id                      UUID;
    _team_member_id               UUID;
    _is_admin                     BOOLEAN;
    _phase_id_to_assign           UUID;
BEGIN
    _reporter_id = (_body ->> 'reporter_id')::UUID;
    _project_id  = (_body ->> 'project_id')::UUID;
    _parent_task = (_body ->> 'parent_task_id')::UUID;
    _schedule_id = (_body ->> 'schedule_id')::UUID;
    _description = (_body ->> 'description')::TEXT;

    IF _parent_task IS NOT NULL THEN
        SELECT p.auto_assign_subtask_phase, tp.phase_id
        INTO _auto_assign_subtask_phase, _parent_phase_id
        FROM projects p
        LEFT JOIN task_phase tp ON tp.task_id = _parent_task
        WHERE p.id = _project_id;
    END IF;

    IF (_body ->> 'phase_id')::UUID IS NOT NULL THEN
        _phase_id_to_assign := (_body ->> 'phase_id')::UUID;
    ELSIF _auto_assign_subtask_phase IS TRUE AND _parent_phase_id IS NOT NULL THEN
        _phase_id_to_assign := _parent_phase_id;
    ELSE
        _phase_id_to_assign := NULL;
    END IF;

    _status_id := COALESCE(
        (_body ->> 'status_id')::UUID,
        (SELECT id
         FROM task_statuses
         WHERE project_id = _project_id
           AND category_id IN (SELECT id FROM sys_task_status_categories WHERE is_todo IS TRUE)
         LIMIT 1)
    );
    _priority_id := COALESCE((_body ->> 'priority_id')::UUID, (SELECT id FROM task_priorities WHERE value = 1));
    _start_date  := (_body ->> 'start_date')::TIMESTAMP;
    _end_date    := (_body ->> 'end_date')::TIMESTAMP;

    SELECT COALESCE(MAX(GREATEST(
        COALESCE(sort_order, 0),
        COALESCE(roadmap_sort_order, 0),
        COALESCE(status_sort_order, 0),
        COALESCE(priority_sort_order, 0),
        COALESCE(phase_sort_order, 0),
        COALESCE(member_sort_order, 0)
    )) + 1, 0)
    INTO _next_sort_order
    FROM tasks
    WHERE project_id = _project_id;

    INSERT INTO tasks (
        name,
        priority_id,
        project_id,
        reporter_id,
        status_id,
        parent_task_id,
        sort_order,
        roadmap_sort_order,
        status_sort_order,
        priority_sort_order,
        phase_sort_order,
        member_sort_order,
        start_date,
        end_date,
        schedule_id,
        description
    )
    VALUES (
        SUBSTRING(TRIM((_body ->> 'name')::TEXT), 1, 250),
        _priority_id,
        _project_id,
        _reporter_id,
        _status_id,
        _parent_task,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _next_sort_order,
        _start_date,
        _end_date,
        _schedule_id,
        _description
    )
    RETURNING id INTO _task_id;

    PERFORM handle_on_task_phase_change(_task_id, _phase_id_to_assign);

    SELECT auto_assign_task_creator, team_id
    INTO _auto_assign_task_creator, _team_id
    FROM projects
    WHERE id = _project_id;

    IF _auto_assign_task_creator IS TRUE THEN
        SELECT tm.id, (r.admin_role OR r.owner)
        INTO _team_member_id, _is_admin
        FROM team_members tm
        INNER JOIN roles r ON tm.role_id = r.id
        WHERE tm.user_id = _reporter_id
          AND tm.team_id = _team_id;

        IF _team_member_id IS NOT NULL THEN
            IF NOT EXISTS (
                SELECT 1 FROM project_members
                WHERE project_id = _project_id
                  AND team_member_id = _team_member_id
            ) THEN
                IF _is_admin IS TRUE THEN
                    PERFORM create_task_assignee(_team_member_id, _project_id, _task_id, _reporter_id);
                END IF;
            ELSE
                PERFORM create_task_assignee(_team_member_id, _project_id, _task_id, _reporter_id);
            END IF;
        END IF;
    END IF;

    RETURN get_single_task(_task_id);
END;
$$;
  `);
};
