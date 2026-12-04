'use strict';

// A status can retain its old team after its project is moved. Deleting that
// team would otherwise cascade through the status to tasks in another team.
exports.up = (pgm) => {
  pgm.sql(`
    CREATE FUNCTION guard_team_external_project_statuses() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM task_statuses s
        JOIN projects p ON p.id = s.project_id
        WHERE s.team_id = OLD.id
          AND p.team_id IS DISTINCT FROM OLD.id
      ) THEN
        RAISE EXCEPTION 'Team has task statuses belonging to projects in another team'
          USING ERRCODE = '23503', CONSTRAINT = 'team_external_project_statuses_guard';
      END IF;
      RETURN OLD;
    END;
    $$;

    CREATE TRIGGER team_external_project_statuses_guard
    BEFORE DELETE ON teams
    FOR EACH ROW EXECUTE FUNCTION guard_team_external_project_statuses();
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS team_external_project_statuses_guard ON teams;
    DROP FUNCTION IF EXISTS guard_team_external_project_statuses();
  `);
};
