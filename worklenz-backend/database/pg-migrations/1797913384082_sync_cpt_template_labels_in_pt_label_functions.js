"use strict";

/**
 * Keep cpt_template_labels in sync when labels are added or created via
 * add_or_remove_pt_task_label and assign_or_create_pt_label.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION add_or_remove_pt_task_label(_task_id uuid, _label_id uuid) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _result JSON;
    BEGIN
        IF EXISTS(SELECT task_id FROM cpt_task_labels WHERE task_id = _task_id AND label_id = _label_id)
        THEN
            DELETE FROM cpt_task_labels WHERE task_id = _task_id AND label_id = _label_id;
        ELSE
            INSERT INTO cpt_task_labels (task_id, label_id) VALUES (_task_id, _label_id);
            INSERT INTO cpt_template_labels (template_id, label_id)
            SELECT ct.template_id, _label_id
            FROM cpt_tasks ct
            JOIN custom_project_templates cpt ON cpt.id = ct.template_id
            JOIN team_labels tl ON tl.id = _label_id AND tl.team_id = cpt.team_id
            WHERE ct.id = _task_id
              AND ct.template_id IS NOT NULL
            ON CONFLICT (template_id, label_id) DO NOTHING;
        END IF;

        SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(rec))), '[]'::JSON)
        INTO _result
        FROM (SELECT cpt_task_labels.label_id AS id,
                     (SELECT name FROM team_labels WHERE id = cpt_task_labels.label_id) AS name,
                     (SELECT color_code FROM team_labels WHERE id = cpt_task_labels.label_id)
              FROM cpt_task_labels
              WHERE task_id = _task_id
              ORDER BY name) rec;

        RETURN _result;
    END
    $$;

    CREATE OR REPLACE FUNCTION assign_or_create_pt_label(_team_id uuid, _task_id uuid, _name text, _color_code text) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _label_id UUID;
        _is_new   BOOLEAN;
    BEGIN
        SELECT id FROM team_labels WHERE team_id = _team_id AND LOWER(name) = TRIM(LOWER(_name)) INTO _label_id;

        IF (is_null_or_empty(_label_id) IS TRUE)
        THEN
            INSERT INTO team_labels (name, team_id, color_code)
            VALUES (TRIM(_name), _team_id, _color_code)
            RETURNING id INTO _label_id;
            _is_new = TRUE;
        END IF;

        INSERT INTO cpt_task_labels (task_id, label_id) VALUES (_task_id, _label_id);

        INSERT INTO cpt_template_labels (template_id, label_id)
        SELECT ct.template_id, _label_id
        FROM cpt_tasks ct
        JOIN custom_project_templates cpt ON cpt.id = ct.template_id
        JOIN team_labels tl ON tl.id = _label_id AND tl.team_id = cpt.team_id
        WHERE ct.id = _task_id
          AND ct.template_id IS NOT NULL
        ON CONFLICT (template_id, label_id) DO NOTHING;

        RETURN JSON_BUILD_OBJECT('id', _label_id, 'is_new', _is_new);
    END;
    $$;
  `);
};

/**
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.down = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION add_or_remove_pt_task_label(_task_id uuid, _label_id uuid) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _result JSON;
    BEGIN
        IF EXISTS(SELECT task_id FROM cpt_task_labels WHERE task_id = _task_id AND label_id = _label_id)
        THEN
            DELETE FROM cpt_task_labels WHERE task_id = _task_id AND label_id = _label_id;
        ELSE
            INSERT INTO cpt_task_labels (task_id, label_id) VALUES (_task_id, _label_id);
        END IF;

        SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(rec))), '[]'::JSON)
        INTO _result
        FROM (SELECT cpt_task_labels.label_id AS id,
                     (SELECT name FROM team_labels WHERE id = cpt_task_labels.label_id) AS name,
                     (SELECT color_code FROM team_labels WHERE id = cpt_task_labels.label_id)
              FROM cpt_task_labels
              WHERE task_id = _task_id
              ORDER BY name) rec;

        RETURN _result;
    END
    $$;

    CREATE OR REPLACE FUNCTION assign_or_create_pt_label(_team_id uuid, _task_id uuid, _name text, _color_code text) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _label_id UUID;
        _is_new   BOOLEAN;
    BEGIN
        SELECT id FROM team_labels WHERE team_id = _team_id AND LOWER(name) = TRIM(LOWER(_name)) INTO _label_id;

        IF (is_null_or_empty(_label_id) IS TRUE)
        THEN
            INSERT INTO team_labels (name, team_id, color_code)
            VALUES (TRIM(_name), _team_id, _color_code)
            RETURNING id INTO _label_id;
            _is_new = TRUE;
        END IF;

        INSERT INTO cpt_task_labels (task_id, label_id) VALUES (_task_id, _label_id);

        RETURN JSON_BUILD_OBJECT('id', _label_id, 'is_new', _is_new);
    END;
    $$;
  `);
};
