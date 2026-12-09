'use strict';

/**
 * The account setup wizard asks for the organization name but complete_account_setup only
 * renamed the team, so organizations.organization_name kept the person's name (admin center,
 * billing and invoices showed it). Wrap the existing function so the owner's organization is
 * renamed as well. The wrapped function is left untouched.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
    ALTER FUNCTION complete_account_setup(uuid, uuid, json) RENAME TO complete_account_setup_base;

    CREATE FUNCTION complete_account_setup(_user_id uuid, _team_id uuid, _body json) RETURNS json
        LANGUAGE plpgsql
    AS
    $$
    BEGIN
        IF NULLIF(TRIM(COALESCE(_body ->> 'team_name', '')), '') IS NOT NULL THEN
            UPDATE organizations
            SET organization_name = TRIM(_body ->> 'team_name')
            WHERE id = (SELECT organization_id FROM teams WHERE id = _team_id AND user_id = _user_id)
              AND user_id = _user_id;
        END IF;

        RETURN complete_account_setup_base(_user_id, _team_id, _body);
    END;
    $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`
    DROP FUNCTION complete_account_setup(uuid, uuid, json);
    ALTER FUNCTION complete_account_setup_base(uuid, uuid, json) RENAME TO complete_account_setup;
  `);
};
