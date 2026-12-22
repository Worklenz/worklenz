"use strict";

exports.up = pgm => pgm.sql(`
  CREATE FUNCTION reject_read_only_task_assignee() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE member record;
  BEGIN
    IF TG_OP = 'UPDATE' AND (OLD.task_id, OLD.team_member_id, OLD.project_member_id)
        IS NOT DISTINCT FROM (NEW.task_id, NEW.team_member_id, NEW.project_member_id) THEN
      RETURN NEW;
    END IF;
    -- Serialize assignment against a concurrent restriction or restoration.
    FOR member IN
      SELECT tm.is_read_only FROM team_members tm
      WHERE tm.id IN (NEW.team_member_id,
        (SELECT pm.team_member_id FROM project_members pm WHERE pm.id = NEW.project_member_id))
      ORDER BY tm.id FOR SHARE
    LOOP
      IF member.is_read_only THEN
        RAISE EXCEPTION USING ERRCODE = 'WL403', MESSAGE = 'MEMBER_READ_ONLY';
      END IF;
    END LOOP;
    RETURN NEW;
  END $$;

  -- AFTER INSERT leaves idempotent ON CONFLICT DO NOTHING and existing assignments intact.
  CREATE TRIGGER guard_read_only_task_assignee
    AFTER INSERT OR UPDATE OF task_id, team_member_id, project_member_id ON tasks_assignees
    FOR EACH ROW EXECUTE FUNCTION reject_read_only_task_assignee();
`);

exports.down = pgm => pgm.sql(`
  DROP TRIGGER guard_read_only_task_assignee ON tasks_assignees;
  DROP FUNCTION reject_read_only_task_assignee();
`);
