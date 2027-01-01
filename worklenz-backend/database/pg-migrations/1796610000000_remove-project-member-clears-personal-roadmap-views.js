'use strict';
// remove_project_member now also deletes the removed member's personal Roadmap tabs for that
// project, so the cleanup commits atomically with the removal (#2610).

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
CREATE OR REPLACE FUNCTION remove_project_member(_id uuid, _user_id uuid, _team_id uuid) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _team_member_id UUID;
    _project_id     UUID;
    _member_user_id UUID;
    _notification   TEXT;
BEGIN
    SELECT project_id FROM project_members WHERE id = _id INTO _project_id;
    SELECT team_member_id FROM project_members WHERE id = _id INTO _team_member_id;
    SELECT user_id FROM team_members WHERE id = _team_member_id INTO _member_user_id;
    DELETE FROM project_members WHERE id = _id;
    DELETE FROM project_member_allocations WHERE project_id = _project_id AND team_member_id = _team_member_id;
    -- A removed member's personal Roadmap tabs go with them (same transaction as the removal).
    DELETE FROM project_saved_views
    WHERE created_by = _member_user_id
      AND project_id = _project_id
      AND base_view = 'roadmap'
      AND visibility = 'personal';

    IF (_member_user_id != _user_id)
    THEN
        _notification =
            CONCAT('You have been removed from the <b>', (SELECT name FROM projects WHERE id = _project_id),
                   '</b> by <b>',
                   (SELECT name FROM users WHERE id = _user_id), '</b>');
        PERFORM create_notification(
            (SELECT user_id FROM team_members WHERE id = _team_member_id),
            _team_id,
            NULL,
            _project_id,
            _notification,
            'notifications.removedFromProject',
            JSONB_BUILD_OBJECT(
                'project', (SELECT name FROM projects WHERE id = _project_id),
                'user', (SELECT name FROM users WHERE id = _user_id)
            ),
            'PROJECT_MEMBER_REMOVED'
            );
    END IF;

    RETURN JSON_BUILD_OBJECT(
        'id', _id,
        'notification', _notification,
        'socket_id', (SELECT socket_id FROM users WHERE id = _member_user_id),
        'project', (SELECT name FROM projects WHERE id = _project_id),
        'project_id', _project_id,
        'project_color', (SELECT color_code FROM projects WHERE id = _project_id),
        'team', (SELECT name FROM teams WHERE id = _team_id),
        'member_user_id', _member_user_id
        );
END;
$$;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
CREATE OR REPLACE FUNCTION remove_project_member(_id uuid, _user_id uuid, _team_id uuid) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _team_member_id UUID;
    _project_id     UUID;
    _member_user_id UUID;
    _notification   TEXT;
BEGIN
    SELECT project_id FROM project_members WHERE id = _id INTO _project_id;
    SELECT team_member_id FROM project_members WHERE id = _id INTO _team_member_id;
    SELECT user_id FROM team_members WHERE id = _team_member_id INTO _member_user_id;
    DELETE FROM project_members WHERE id = _id;
    DELETE FROM project_member_allocations WHERE project_id = _project_id AND team_member_id = _team_member_id;
    IF (_member_user_id != _user_id)
    THEN
        _notification =
            CONCAT('You have been removed from the <b>', (SELECT name FROM projects WHERE id = _project_id),
                   '</b> by <b>',
                   (SELECT name FROM users WHERE id = _user_id), '</b>');
        PERFORM create_notification(
            (SELECT user_id FROM team_members WHERE id = _team_member_id),
            _team_id,
            NULL,
            _project_id,
            _notification,
            'notifications.removedFromProject',
            JSONB_BUILD_OBJECT(
                'project', (SELECT name FROM projects WHERE id = _project_id),
                'user', (SELECT name FROM users WHERE id = _user_id)
            ),
            'PROJECT_MEMBER_REMOVED'
            );
    END IF;

    RETURN JSON_BUILD_OBJECT(
        'id', _id,
        'notification', _notification,
        'socket_id', (SELECT socket_id FROM users WHERE id = _member_user_id),
        'project', (SELECT name FROM projects WHERE id = _project_id),
        'project_id', _project_id,
        'project_color', (SELECT color_code FROM projects WHERE id = _project_id),
        'team', (SELECT name FROM teams WHERE id = _team_id),
        'member_user_id', _member_user_id
        );
END;
$$;
  `);
};
