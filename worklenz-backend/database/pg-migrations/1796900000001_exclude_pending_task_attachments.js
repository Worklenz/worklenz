'use strict';

/**
 * Exclude pending (unfinished upload) rows from SQL functions that count or copy
 * task_attachments.
 *
 * Patches the live function definitions in place (matching
 * 1790337600000_order_statuses_in_task_form_view_model.js) so unrelated
 * changes such as `ORDER BY sort_order` or `completed_at` are preserved.
 *
 * Affected functions:
 * - get_task_form_view_model(uuid,uuid,uuid,uuid)
 *     (latest full definition: 1777248001000_add_due_time_to_task_form_view_model.js,
 *      later patched by 1790337600000_order_statuses_in_task_form_view_model.js)
 * - duplicate_task_shallow(uuid,uuid,jsonb,uuid,uuid)
 *     (latest definition: 1788134400000_duplicate_task_cross_project.js)
 * - duplicate_task_shallow(uuid,uuid,jsonb) if the legacy 3-arg overload still exists
 *     (definition: 1766188801000_add_duplicate_task_function.js)
 *
 * Note: team_has_cross_project_dependencies is intentionally left unchanged so
 * pending rows with live FKs still guard team deletion.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
DO $$
DECLARE
  src text;
  updated text;
  sig regprocedure;
BEGIN
  -- 1. get_task_form_view_model: exclude pending attachments from attachments_count
  SELECT pg_get_functiondef('get_task_form_view_model(uuid,uuid,uuid,uuid)'::regprocedure)
  INTO src;

  IF src IS NULL THEN
    RAISE EXCEPTION 'get_task_form_view_model(uuid,uuid,uuid,uuid) not found';
  END IF;

  IF src ~ 'FROM\\s+task_attachments\\s+WHERE\\s+task_id\\s*=\\s*tasks\\.id\\s+AND\\s+status\\s*=\\s*''active''' THEN
    RAISE NOTICE 'get_task_form_view_model already excludes pending task_attachments';
  ELSE
    updated := regexp_replace(
      src,
      'FROM\\s+task_attachments\\s+WHERE\\s+task_id\\s*=\\s*tasks\\.id\\s*\\)\\s+AS\\s+attachments_count',
      'FROM task_attachments WHERE task_id = tasks.id AND status = ''active'') AS attachments_count',
      'g'
    );

    IF updated = src THEN
      RAISE EXCEPTION 'Failed to patch get_task_form_view_model: attachments_count subquery not found';
    END IF;

    EXECUTE updated;
  END IF;

  -- 2. duplicate_task_shallow (5-arg current overload, plus legacy 3-arg overload if present)
  IF to_regprocedure('duplicate_task_shallow(uuid,uuid,jsonb,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'duplicate_task_shallow(uuid,uuid,jsonb,uuid,uuid) not found';
  END IF;

  FOR sig IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema()
      AND p.proname = 'duplicate_task_shallow'
      AND oidvectortypes(p.proargtypes) IN (
        'uuid, uuid, jsonb, uuid, uuid',
        'uuid, uuid, jsonb'
      )
  LOOP
    SELECT pg_get_functiondef(sig) INTO src;

    IF src ~ 'FROM\\s+task_attachments\\s+WHERE\\s+task_id\\s*=\\s*p_original_task_id\\s+AND\\s+status\\s*=\\s*''active''' THEN
      RAISE NOTICE '% already excludes pending task_attachments', sig;
      CONTINUE;
    END IF;

    updated := regexp_replace(
      src,
      'FROM\\s+task_attachments\\s+WHERE\\s+task_id\\s*=\\s*p_original_task_id\\s*;',
      E'FROM task_attachments\\n    WHERE task_id = p_original_task_id AND status = ''active'';',
      'g'
    );

    IF updated = src THEN
      RAISE EXCEPTION 'Failed to patch %: task_attachments copy query not found', sig;
    END IF;

    EXECUTE updated;
  END LOOP;
END $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
DO $$
DECLARE
  src text;
  updated text;
  sig regprocedure;
BEGIN
  -- 1. Restore get_task_form_view_model
  IF to_regprocedure('get_task_form_view_model(uuid,uuid,uuid,uuid)') IS NOT NULL THEN
    SELECT pg_get_functiondef('get_task_form_view_model(uuid,uuid,uuid,uuid)'::regprocedure)
    INTO src;

    updated := regexp_replace(
      src,
      'FROM\\s+task_attachments\\s+WHERE\\s+task_id\\s*=\\s*tasks\\.id\\s+AND\\s+status\\s*=\\s*''active''\\s*\\)\\s+AS\\s+attachments_count',
      'FROM task_attachments WHERE task_id = tasks.id) AS attachments_count',
      'g'
    );

    IF updated <> src THEN
      EXECUTE updated;
    END IF;
  END IF;

  -- 2. Restore duplicate_task_shallow overloads
  FOR sig IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = current_schema()
      AND p.proname = 'duplicate_task_shallow'
      AND oidvectortypes(p.proargtypes) IN (
        'uuid, uuid, jsonb, uuid, uuid',
        'uuid, uuid, jsonb'
      )
  LOOP
    SELECT pg_get_functiondef(sig) INTO src;

    updated := regexp_replace(
      src,
      'FROM\\s+task_attachments\\s+WHERE\\s+task_id\\s*=\\s*p_original_task_id\\s+AND\\s+status\\s*=\\s*''active''\\s*;',
      E'FROM task_attachments\\n    WHERE task_id = p_original_task_id;',
      'g'
    );

    IF updated <> src THEN
      EXECUTE updated;
    END IF;
  END LOOP;
END $$;
  `);
};
