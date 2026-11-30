\set ON_ERROR_STOP on

-- Rehearsal only: the destination check deliberately prevents production use.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET CONSTRAINTS ALL DEFERRED;

DO $$
BEGIN
  IF current_database() NOT IN ('ncinga_recovery_rehearsal', 'ncinga_recovery_rehearsal_verify')
     OR inet_server_addr() <> '127.0.0.1'::inet THEN
    RAISE EXCEPTION 'This script is restricted to the local rehearsal database';
  END IF;
  IF (SELECT count(*) FROM recovery_stage.task_statuses) <> 44
     OR (SELECT count(*) FROM recovery_stage.tasks) <> 2059 THEN
    RAISE EXCEPTION 'Unexpected recovery scope';
  END IF;
  IF EXISTS (SELECT 1 FROM recovery_stage.tasks s JOIN tasks t ON t.id=s.id)
     OR EXISTS (SELECT 1 FROM recovery_stage.task_statuses s JOIN task_statuses t ON t.id=s.id)
     OR EXISTS (SELECT 1 FROM recovery_stage.tasks s JOIN tasks t
                ON t.project_id=s.project_id AND (t.sort_order=s.sort_order OR t.task_no=s.task_no))
     OR EXISTS (SELECT 1 FROM recovery_stage.task_statuses s JOIN task_statuses t
                ON t.project_id=s.project_id AND t.name=s.name)
     OR EXISTS (SELECT 1 FROM recovery_stage.task_activity_logs s JOIN task_activity_logs t ON t.id=s.id
                WHERE t.task_id IS NOT NULL AND t.task_id IS DISTINCT FROM s.task_id)
     OR EXISTS (SELECT 1 FROM recovery_stage.tasks_assignees a
                JOIN recovery_stage.team_members old_tm ON old_tm.id=a.team_member_id
                JOIN project_members pm ON pm.id=a.project_member_id
                JOIN team_members tm ON tm.id=pm.team_member_id
                WHERE old_tm.user_id IS DISTINCT FROM tm.user_id) THEN
    RAISE EXCEPTION 'Recovery preflight found conflicting records';
  END IF;
  IF (SELECT count(*) FROM task_statuses s JOIN projects p ON p.id=s.project_id
      JOIN teams t ON t.id=p.team_id
      WHERE t.organization_id='f8643143-7d8a-436e-b48b-9bfab3c872f7'
        AND s.team_id IS DISTINCT FROM p.team_id) <> 69 THEN
    RAISE EXCEPTION 'Existing mismatched status count changed';
  END IF;
END $$;

CREATE TEMP TABLE project_counter_before ON COMMIT DROP AS
SELECT id, tasks_counter FROM projects WHERE id IN (SELECT DISTINCT project_id FROM recovery_stage.tasks);

-- Existing task and status IDs are retained; only the status owner changes.
UPDATE task_statuses s SET team_id=p.team_id
FROM projects p JOIN teams t ON t.id=p.team_id
WHERE s.project_id=p.id AND t.organization_id='f8643143-7d8a-436e-b48b-9bfab3c872f7'
  AND s.team_id IS DISTINCT FROM p.team_id;

INSERT INTO task_statuses
SELECT (jsonb_populate_record(s, jsonb_build_object('team_id', p.team_id))).*
FROM recovery_stage.task_statuses s JOIN projects p ON p.id=s.project_id;

-- Reuse labels that still exist; restore missing labels under the project team.
INSERT INTO team_labels
SELECT (jsonb_populate_record(s, jsonb_build_object('team_id', '4253ecd8-7eb1-42a3-b067-2d10a69c847d'::uuid))).*
FROM recovery_stage.team_labels s WHERE NOT EXISTS (SELECT 1 FROM team_labels l WHERE l.id=s.id);

-- The normal insert triggers renumber tasks, change project counters, and create
-- fresh status-history rows. Disable user triggers transactionally for this
-- isolated rehearsal, then restore the originals and their history explicitly.
ALTER TABLE tasks DISABLE TRIGGER USER;
INSERT INTO tasks SELECT * FROM recovery_stage.tasks;
ALTER TABLE tasks ENABLE TRIGGER USER;

INSERT INTO task_comments SELECT * FROM recovery_stage.task_comments;
INSERT INTO task_comment_contents SELECT * FROM recovery_stage.task_comment_contents;
INSERT INTO task_labels SELECT * FROM recovery_stage.task_labels;
INSERT INTO task_phase SELECT * FROM recovery_stage.task_phase;
INSERT INTO task_recurring_templates SELECT * FROM recovery_stage.task_recurring_templates;
INSERT INTO task_subscribers SELECT * FROM recovery_stage.task_subscribers;
INSERT INTO task_updates SELECT * FROM recovery_stage.task_updates;
INSERT INTO task_work_log SELECT * FROM recovery_stage.task_work_log;
INSERT INTO task_status_history SELECT * FROM recovery_stage.task_status_history;
INSERT INTO cfd_daily_snapshots SELECT * FROM recovery_stage.cfd_daily_snapshots;

-- The retained project member is the same user; its team-member ID may have
-- changed when an old team was removed.
INSERT INTO tasks_assignees
SELECT (jsonb_populate_record(s, jsonb_build_object('team_member_id', pm.team_member_id))).*
FROM recovery_stage.tasks_assignees s JOIN project_members pm ON pm.id=s.project_member_id;

-- Preserve current audit records, reconnecting only cleared links. Original
-- backup rows, including their former team IDs, remain in recovery_stage.
UPDATE task_activity_logs live SET task_id=s.task_id
FROM recovery_stage.task_activity_logs s
WHERE live.id=s.id AND live.task_id IS NULL;
INSERT INTO task_activity_logs
SELECT (jsonb_populate_record(s, jsonb_build_object('team_id',
  CASE WHEN old_team.id IS NULL THEN p.team_id ELSE s.team_id END))).*
FROM recovery_stage.task_activity_logs s
JOIN projects p ON p.id=s.project_id
LEFT JOIN teams old_team ON old_team.id=s.team_id
WHERE NOT EXISTS (SELECT 1 FROM task_activity_logs live WHERE live.id=s.id);

-- Historical notifications are deliberately not reinserted in this rehearsal:
-- their potential user-facing effects require a separate recovery decision.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM recovery_stage.tasks s LEFT JOIN tasks t ON t.id=s.id WHERE t.id IS NULL)
     OR EXISTS (SELECT 1 FROM recovery_stage.task_statuses s LEFT JOIN task_statuses t ON t.id=s.id WHERE t.id IS NULL)
     OR EXISTS (SELECT 1 FROM project_counter_before b JOIN projects p ON p.id=b.id
                WHERE p.tasks_counter IS DISTINCT FROM b.tasks_counter)
     OR EXISTS (SELECT 1 FROM task_statuses s JOIN projects p ON p.id=s.project_id
                JOIN teams t ON t.id=p.team_id
                WHERE t.organization_id='f8643143-7d8a-436e-b48b-9bfab3c872f7'
                  AND s.team_id IS DISTINCT FROM p.team_id) THEN
    RAISE EXCEPTION 'Recovery verification failed';
  END IF;
END $$;

COMMIT;
