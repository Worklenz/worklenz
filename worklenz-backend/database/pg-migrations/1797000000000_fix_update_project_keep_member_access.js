'use strict';

/**
 * Fix update_project(_body json) so saving project settings does not reset every
 * project member's access level to MEMBER (which also triggered
 * sync_team_member_guest_status to clear team_members.is_guest).
 *
 * Only previous PROJECT_MANAGER rows are demoted to MEMBER (with finance_access
 * cleared) when the manager changes or is cleared. Also guard
 * update_project_manager against promoting an existing GUEST row to
 * PROJECT_MANAGER.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION update_project(_body json) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _user_id                        UUID;
        _team_id                        UUID;
        _client_id                      UUID;
        _project_id                     UUID;
        _project_manager_team_member_id UUID;
        _client_name                    TEXT;
        _project_name                   TEXT;
        _body_jsonb                     JSONB;
    BEGIN
        _client_name = TRIM((_body ->> 'client_name')::TEXT);
        _project_name = TRIM((_body ->> 'name')::TEXT);
        _user_id = (_body ->> 'user_id')::UUID;
        _team_id = (_body ->> 'team_id')::UUID;
        _project_manager_team_member_id = (_body ->> 'team_member_id')::UUID;
        _body_jsonb = _body::JSONB;

        PERFORM set_config('worklenz.actor_user_id', COALESCE(_user_id::TEXT, ''), TRUE);
        SELECT c.id
          FROM clients c
          LEFT JOIN projects cur ON cur.id = (_body ->> 'id')::UUID AND cur.team_id = _team_id AND cur.client_id = c.id
         WHERE c.team_id = _team_id
           AND (c.deleted_at IS NULL OR cur.id IS NOT NULL)
           AND (LOWER(TRIM(c.name)) = LOWER(_client_name)
                OR (LOWER(TRIM(c.company_name)) = LOWER(_client_name)
                    AND (cur.id IS NOT NULL OR c.id::TEXT = _body ->> 'client_id')))
         ORDER BY (c.id::TEXT IS NOT DISTINCT FROM _body ->> 'client_id') DESC, (cur.id IS NOT NULL) DESC, c.created_at
         LIMIT 1
          INTO _client_id;

        IF is_null_or_empty(_client_id) IS TRUE AND is_null_or_empty(_client_name) IS FALSE
        THEN
            INSERT INTO clients (name, team_id) VALUES (_client_name, _team_id) RETURNING id INTO _client_id;
        END IF;

        IF EXISTS(
            SELECT name FROM projects WHERE LOWER(name) = LOWER(_project_name)
                                        AND team_id = _team_id AND id != (_body ->> 'id')::UUID
        )
        THEN
            RAISE 'PROJECT_EXISTS_ERROR:%', _project_name;
        END IF;

        UPDATE projects
        SET name                     = _project_name,
            notes                    = (_body ->> 'notes')::TEXT,
            color_code               = (_body ->> 'color_code')::TEXT,
            status_id                = (_body ->> 'status_id')::UUID,
            health_id                = (_body ->> 'health_id')::UUID,
            priority_id              = COALESCE((_body ->> 'priority_id')::UUID, (SELECT id FROM sys_project_priorities WHERE name = 'Medium' LIMIT 1)),
            key                      = (_body ->> 'key')::TEXT,
            start_date               = (_body ->> 'start_date')::TIMESTAMPTZ,
            end_date                 = (_body ->> 'end_date')::TIMESTAMPTZ,
            client_id                = _client_id,
            folder_id                = (_body ->> 'folder_id')::UUID,
            category_id              = (_body ->> 'category_id')::UUID,
            updated_at               = CURRENT_TIMESTAMP,
            estimated_working_days   = (_body ->> 'working_days')::INTEGER,
            estimated_man_days       = (_body ->> 'man_days')::INTEGER,
            hours_per_day            = (_body ->> 'hours_per_day')::INTEGER,
            use_manual_progress      = COALESCE((_body ->> 'use_manual_progress')::BOOLEAN, FALSE),
            use_weighted_progress    = COALESCE((_body ->> 'use_weighted_progress')::BOOLEAN, FALSE),
            use_time_progress        = COALESCE((_body ->> 'use_time_progress')::BOOLEAN, FALSE),
            auto_assign_task_creator = COALESCE((_body ->> 'auto_assign_task_creator')::BOOLEAN, FALSE),
            restrict_task_creation   = COALESCE((_body ->> 'restrict_task_creation')::BOOLEAN, FALSE),
            phase_assignees_enabled  = COALESCE((_body ->> 'phase_assignees_enabled')::BOOLEAN, FALSE),
            auto_assign_subtask_phase = COALESCE((_body ->> 'auto_assign_subtask_phase')::BOOLEAN, FALSE),
            restrict_tasks_to_assignee = CASE
                WHEN _body_jsonb ? 'restrict_tasks_to_assignee'
                THEN COALESCE((_body ->> 'restrict_tasks_to_assignee')::BOOLEAN, FALSE)
                ELSE restrict_tasks_to_assignee
            END,
            members_can_view_client_team = CASE
                WHEN _body_jsonb ? 'members_can_view_client_team'
                THEN COALESCE((_body ->> 'members_can_view_client_team')::BOOLEAN, FALSE)
                ELSE members_can_view_client_team
            END
        WHERE id = (_body ->> 'id')::UUID
          AND team_id = _team_id
        RETURNING id INTO _project_id;

        UPDATE project_members
        SET project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'MEMBER'),
            finance_access          = FALSE
        WHERE project_id = _project_id
          AND project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER')
          AND team_member_id IS DISTINCT FROM _project_manager_team_member_id;

        IF _project_manager_team_member_id IS NOT NULL
           AND NOT EXISTS (
               SELECT 1
               FROM project_members
               WHERE project_id = _project_id
                 AND team_member_id = _project_manager_team_member_id
                 AND project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER')
           )
        THEN
            PERFORM update_project_manager(_project_manager_team_member_id, _project_id::UUID);
        END IF;

        RETURN JSON_BUILD_OBJECT(
            'id', _project_id,
            'name', (_body ->> 'name')::TEXT,
            'project_manager_id', _project_manager_team_member_id::UUID
        );
    END;
    $$;

    CREATE OR REPLACE FUNCTION update_project_manager(_team_member_id uuid, _project_id uuid) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _project_member_id UUID;
        _team_id           UUID;
        _user_id           UUID;
        _project_member    JSON;
    BEGIN
        SELECT id
        FROM project_members
        WHERE team_member_id = _team_member_id
          AND project_id = _project_id
        INTO _project_member_id;

        SELECT team_id FROM team_members WHERE id = _team_member_id INTO _team_id;
        SELECT user_id FROM team_members WHERE id = _team_member_id INTO _user_id;

        IF EXISTS (
            SELECT 1
            FROM project_members pm
            JOIN project_access_levels pal ON pal.id = pm.project_access_level_id
            JOIN projects p ON p.id = pm.project_id
            WHERE pm.team_member_id = _team_member_id
              AND p.team_id = _team_id
              AND pal.key = 'GUEST'
        )
        THEN
            RAISE 'MEMBER_DIFFERENT_ACCESS_LEVEL:GUEST';
        END IF;

        IF is_null_or_empty(_project_member_id)
        THEN
            SELECT create_project_member(JSON_BUILD_OBJECT(
                    'team_member_id', _team_member_id,
                    'team_id', _team_id,
                    'project_id', _project_id,
                    'user_id', _user_id,
                    'access_level', 'PROJECT_MANAGER'::TEXT
                ))
            INTO _project_member;

            SELECT id
            FROM project_members
            WHERE team_member_id = _team_member_id
              AND project_id = _project_id
            INTO _project_member_id;
        END IF;

        UPDATE project_members
        SET project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER'),
            finance_access = TRUE
        WHERE id = _project_member_id
          AND project_id = _project_id;

        RETURN JSON_BUILD_OBJECT(
                'project_member_id', _project_member_id,
                'team_member_id', _team_member_id,
                'team_id', _team_id,
                'user_id', _user_id
            );
    END
    $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION update_project(_body json) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _user_id                        UUID;
        _team_id                        UUID;
        _client_id                      UUID;
        _project_id                     UUID;
        _project_manager_team_member_id UUID;
        _client_name                    TEXT;
        _project_name                   TEXT;
        _body_jsonb                     JSONB;
    BEGIN
        _client_name = TRIM((_body ->> 'client_name')::TEXT);
        _project_name = TRIM((_body ->> 'name')::TEXT);
        _user_id = (_body ->> 'user_id')::UUID;
        _team_id = (_body ->> 'team_id')::UUID;
        _project_manager_team_member_id = (_body ->> 'team_member_id')::UUID;
        _body_jsonb = _body::JSONB;

        PERFORM set_config('worklenz.actor_user_id', COALESCE(_user_id::TEXT, ''), TRUE);
        SELECT c.id
          FROM clients c
          LEFT JOIN projects cur ON cur.id = (_body ->> 'id')::UUID AND cur.team_id = _team_id AND cur.client_id = c.id
         WHERE c.team_id = _team_id
           AND (c.deleted_at IS NULL OR cur.id IS NOT NULL)
           AND (LOWER(TRIM(c.name)) = LOWER(_client_name)
                OR (LOWER(TRIM(c.company_name)) = LOWER(_client_name)
                    AND (cur.id IS NOT NULL OR c.id::TEXT = _body ->> 'client_id')))
         ORDER BY (c.id::TEXT IS NOT DISTINCT FROM _body ->> 'client_id') DESC, (cur.id IS NOT NULL) DESC, c.created_at
         LIMIT 1
          INTO _client_id;

        IF is_null_or_empty(_client_id) IS TRUE AND is_null_or_empty(_client_name) IS FALSE
        THEN
            INSERT INTO clients (name, team_id) VALUES (_client_name, _team_id) RETURNING id INTO _client_id;
        END IF;

        IF EXISTS(
            SELECT name FROM projects WHERE LOWER(name) = LOWER(_project_name)
                                        AND team_id = _team_id AND id != (_body ->> 'id')::UUID
        )
        THEN
            RAISE 'PROJECT_EXISTS_ERROR:%', _project_name;
        END IF;

        UPDATE projects
        SET name                     = _project_name,
            notes                    = (_body ->> 'notes')::TEXT,
            color_code               = (_body ->> 'color_code')::TEXT,
            status_id                = (_body ->> 'status_id')::UUID,
            health_id                = (_body ->> 'health_id')::UUID,
            priority_id              = COALESCE((_body ->> 'priority_id')::UUID, (SELECT id FROM sys_project_priorities WHERE name = 'Medium' LIMIT 1)),
            key                      = (_body ->> 'key')::TEXT,
            start_date               = (_body ->> 'start_date')::TIMESTAMPTZ,
            end_date                 = (_body ->> 'end_date')::TIMESTAMPTZ,
            client_id                = _client_id,
            folder_id                = (_body ->> 'folder_id')::UUID,
            category_id              = (_body ->> 'category_id')::UUID,
            updated_at               = CURRENT_TIMESTAMP,
            estimated_working_days   = (_body ->> 'working_days')::INTEGER,
            estimated_man_days       = (_body ->> 'man_days')::INTEGER,
            hours_per_day            = (_body ->> 'hours_per_day')::INTEGER,
            use_manual_progress      = COALESCE((_body ->> 'use_manual_progress')::BOOLEAN, FALSE),
            use_weighted_progress    = COALESCE((_body ->> 'use_weighted_progress')::BOOLEAN, FALSE),
            use_time_progress        = COALESCE((_body ->> 'use_time_progress')::BOOLEAN, FALSE),
            auto_assign_task_creator = COALESCE((_body ->> 'auto_assign_task_creator')::BOOLEAN, FALSE),
            restrict_task_creation   = COALESCE((_body ->> 'restrict_task_creation')::BOOLEAN, FALSE),
            phase_assignees_enabled  = COALESCE((_body ->> 'phase_assignees_enabled')::BOOLEAN, FALSE),
            auto_assign_subtask_phase = COALESCE((_body ->> 'auto_assign_subtask_phase')::BOOLEAN, FALSE),
            restrict_tasks_to_assignee = CASE
                WHEN _body_jsonb ? 'restrict_tasks_to_assignee'
                THEN COALESCE((_body ->> 'restrict_tasks_to_assignee')::BOOLEAN, FALSE)
                ELSE restrict_tasks_to_assignee
            END,
            members_can_view_client_team = CASE
                WHEN _body_jsonb ? 'members_can_view_client_team'
                THEN COALESCE((_body ->> 'members_can_view_client_team')::BOOLEAN, FALSE)
                ELSE members_can_view_client_team
            END
        WHERE id = (_body ->> 'id')::UUID
          AND team_id = _team_id
        RETURNING id INTO _project_id;

        UPDATE project_members SET project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'MEMBER') WHERE project_id = _project_id;

        IF NOT (_project_manager_team_member_id IS NULL)
        THEN
            PERFORM update_project_manager(_project_manager_team_member_id, _project_id::UUID);
        END IF;

        RETURN JSON_BUILD_OBJECT(
            'id', _project_id,
            'name', (_body ->> 'name')::TEXT,
            'project_manager_id', _project_manager_team_member_id::UUID
        );
    END;
    $$;

    CREATE OR REPLACE FUNCTION update_project_manager(_team_member_id uuid, _project_id uuid) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _project_member_id UUID;
        _team_id           UUID;
        _user_id           UUID;
        _project_member    JSON;
    BEGIN
        SELECT id
        FROM project_members
        WHERE team_member_id = _team_member_id
          AND project_id = _project_id
        INTO _project_member_id;

        SELECT team_id FROM team_members WHERE id = _team_member_id INTO _team_id;
        SELECT user_id FROM team_members WHERE id = _team_member_id INTO _user_id;

        IF is_null_or_empty(_project_member_id)
        THEN
            SELECT create_project_member(JSON_BUILD_OBJECT(
                    'team_member_id', _team_member_id,
                    'team_id', _team_id,
                    'project_id', _project_id,
                    'user_id', _user_id,
                    'access_level', 'PROJECT_MANAGER'::TEXT
                ))
            INTO _project_member;

            SELECT id
            FROM project_members
            WHERE team_member_id = _team_member_id
              AND project_id = _project_id
            INTO _project_member_id;
        END IF;

        UPDATE project_members
        SET project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER'),
            finance_access = TRUE
        WHERE id = _project_member_id
          AND project_id = _project_id;

        RETURN JSON_BUILD_OBJECT(
                'project_member_id', _project_member_id,
                'team_member_id', _team_member_id,
                'team_id', _team_id,
                'user_id', _user_id
            );
    END
    $$;
  `);
};
