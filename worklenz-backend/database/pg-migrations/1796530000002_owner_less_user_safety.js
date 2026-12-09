'use strict';

/**
 * Invite-first signup (1796530000000) creates users who own no organization and no team. Three
 * existing functions assumed every user owns one:
 *
 *  - create_new_team(text, uuid) looked the organization up by the signed-in user, so a member
 *    creating a team got organization_id = NULL on a team owned by the inviter.
 *  - remove_team_member reset the removed user's active_team to a team they own, i.e. NULL for an
 *    invitee, which leaves them with no session. It now falls back to another membership.
 *
 * Both bodies are the latest definitions (1758412804000 and 1790768082889) with only the
 * lookups below changed.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`
CREATE OR REPLACE FUNCTION create_new_team(_name text, _user_id uuid) RETURNS json
    LANGUAGE plpgsql
AS
$$
DECLARE
    _owner_id          UUID;
    _team_id           UUID;
    _organization_id   UUID;
    _admin_role_id     UUID;
    _owner_role_id     UUID;
    _trimmed_team_name TEXT;
BEGIN
    _trimmed_team_name = TRIM(_name);
    -- the team is created under the active team's owner and organization, not the caller's
    SELECT user_id INTO _owner_id FROM teams WHERE id = (SELECT active_team FROM users WHERE id = _user_id);
    SELECT id INTO _organization_id FROM organizations WHERE user_id = _owner_id;

    INSERT INTO teams (name, user_id, organization_id)
    VALUES (_trimmed_team_name, _owner_id, _organization_id)
    RETURNING id INTO _team_id;

    INSERT INTO roles (name, team_id, default_role) VALUES ('Member', _team_id, TRUE);
    INSERT INTO roles (name, team_id, admin_role) VALUES ('Admin', _team_id, TRUE) RETURNING id INTO _admin_role_id;
    INSERT INTO roles (name, team_id, admin_role) VALUES ('Team Lead', _team_id, FALSE);
    INSERT INTO roles (name, team_id, owner) VALUES ('Owner', _team_id, TRUE) RETURNING id INTO _owner_role_id;

    INSERT INTO team_members (user_id, team_id, role_id)
    VALUES (_owner_id, _team_id, _owner_role_id);

    IF (_user_id <> _owner_id)
    THEN
        INSERT INTO team_members (user_id, team_id, role_id)
        VALUES (_user_id, _team_id, _admin_role_id);
    END IF;

    RETURN JSON_BUILD_OBJECT(
            'id', _user_id,
            'name', (SELECT name FROM users WHERE id = _user_id),
            'team_id', _team_id
        );
END;
$$;

CREATE OR REPLACE FUNCTION remove_team_member(_id uuid, _user_id uuid, _team_id uuid) RETURNS JSON
    LANGUAGE plpgsql
AS
$$
DECLARE
    _removed_user_id   UUID;
    _removed_team_name TEXT;
    _message           TEXT;
    _message_key       TEXT;
    _message_params    JSONB;
BEGIN
    SELECT user_id FROM team_members WHERE id = _id INTO _removed_user_id;
    SELECT name FROM teams WHERE id = _team_id INTO _removed_team_name;

    UPDATE users
    SET active_team = COALESCE(
            (SELECT id FROM teams WHERE user_id = _removed_user_id LIMIT 1),
            (SELECT tm.team_id
             FROM team_members tm
             WHERE tm.user_id = _removed_user_id
               AND tm.team_id <> _team_id
               AND tm.active IS TRUE
             ORDER BY tm.created_at
             LIMIT 1))
    WHERE active_team = _team_id
      AND id = _removed_user_id;

    _message = CONCAT('You have been removed from <b>', (SELECT name FROM teams WHERE id = _team_id), '</b> by <b>',
               (SELECT name FROM users WHERE id = _user_id), '</b>');
    _message_key = 'notifications.removedFromTeam';
    _message_params = JSONB_BUILD_OBJECT(
        'team', (SELECT name FROM teams WHERE id = _team_id),
        'user', (SELECT name FROM users WHERE id = _user_id)
    );

    PERFORM create_notification(
        _removed_user_id,
        _team_id,
        NULL,
        NULL,
        _message,
        _message_key,
        _message_params,
        'TEAM_MEMBER_REMOVED'
    );

    RETURN JSON_BUILD_OBJECT(
        'user_id', _removed_user_id
    );
END
$$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} _pgm */
exports.down = (_pgm) => {
  // Function replacement; the previous bodies live in 1758412804000 and 1790768082889.
};
