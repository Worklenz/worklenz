'use strict';

/**
 * Phase 2 of the organization onboarding work: lazy workspace creation.
 *
 * With lazy signup a user exists before they own, or belong to, any workspace. deserialize_user
 * inner-joins the active team, so such a user got no session row at all (and the trailing
 * notification_settings insert would run with a NULL team). Wrap it: a user with no active team,
 * no owned team and no active membership gets a minimal session flagged needs_workspace; every
 * other user goes through the untouched original function.
 *
 * Rollback: drop the wrapper and rename deserialize_user_base back. The original function cannot
 * build a session for a user without a team, so accounts that have not created or joined a workspace
 * yet can no longer sign in. To undo the feature, turn LAZY_WORKSPACE_SIGNUP off and keep this
 * migration. Before running down(), list the affected accounts and give each one a workspace:
 *   SELECT id, email FROM users u WHERE is_deleted IS NOT TRUE AND active_team IS NULL
 *     AND NOT EXISTS (SELECT 1 FROM teams WHERE user_id = u.id)
 *     AND NOT EXISTS (SELECT 1 FROM team_members WHERE user_id = u.id AND active);
 * Members who have a team but no active one yet are not listed: down() picks one for them.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`
    ALTER FUNCTION deserialize_user(uuid) RENAME TO deserialize_user_base;

    CREATE FUNCTION deserialize_user(_id uuid) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    DECLARE
        _result JSON;
    BEGIN
        -- A user can gain a membership while having no active team (an approved join request adds
        -- them directly). The base function needs a team, so pick one first.
        UPDATE users u
        SET active_team = (SELECT tm.team_id
                           FROM team_members tm
                           WHERE tm.user_id = u.id
                             AND tm.active IS TRUE
                           ORDER BY tm.created_at
                           LIMIT 1)
        WHERE u.id = _id
          AND u.active_team IS NULL
          AND NOT EXISTS(SELECT 1 FROM teams WHERE user_id = u.id)
          AND EXISTS(SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.active IS TRUE);

        IF EXISTS(SELECT 1 FROM users WHERE id = _id AND active_team IS NULL)
            AND NOT EXISTS(SELECT 1 FROM teams WHERE user_id = _id)
            AND NOT EXISTS(SELECT 1 FROM team_members WHERE user_id = _id AND active IS TRUE)
        THEN
            SELECT JSON_BUILD_OBJECT(
                       'id', u.id,
                       'name', u.name,
                       'email', u.email,
                       'timezone', u.timezone_id,
                       'avatar_url', u.avatar_url,
                       'user_no', u.user_no,
                       'socket_id', u.socket_id,
                       'joined_date', u.created_at,
                       'last_updated', u.updated_at,
                       'my_setup_completed', FALSE,
                       'setup_completed', FALSE,
                       'is_google', (is_null_or_empty(u.google_id) IS FALSE),
                       'language', u.language,
                       'team_id', NULL,
                       'active_team', NULL,
                       'owner', FALSE,
                       'is_admin', FALSE,
                       'needs_workspace', TRUE
                   )
            INTO _result
            FROM users u
            WHERE u.id = _id
              AND u.is_deleted IS NOT TRUE;

            RETURN _result;
        END IF;

        RETURN deserialize_user_base(_id);
    END
    $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.sql(`
    -- A member added directly (an approved join request) gets an active team on their next request,
    -- from the wrapper dropped below. Do it now for those who have not been back since.
    UPDATE users u
    SET active_team = (SELECT tm.team_id
                       FROM team_members tm
                       WHERE tm.user_id = u.id
                         AND tm.active IS TRUE
                       ORDER BY tm.created_at
                       LIMIT 1)
    WHERE u.active_team IS NULL
      AND NOT EXISTS(SELECT 1 FROM teams WHERE user_id = u.id)
      AND EXISTS(SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.active IS TRUE);

    DROP FUNCTION deserialize_user(uuid);
    ALTER FUNCTION deserialize_user_base(uuid) RENAME TO deserialize_user;
  `);
};
