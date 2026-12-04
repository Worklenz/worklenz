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
  assignees = src.assignees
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
    t.progress_mode,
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
    ) AS assignees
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
  `);
};
