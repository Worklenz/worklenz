\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF current_database() NOT IN ('ncinga_recovery_rehearsal', 'ncinga_recovery_rehearsal_verify') OR inet_server_addr() <> '127.0.0.1'::inet THEN
    RAISE EXCEPTION 'This script is restricted to the local rehearsal database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM recovery_stage.project_logs)
     OR EXISTS (SELECT 1 FROM project_invitation_links i JOIN projects p ON p.id=i.project_id
       WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND i.team_id<>p.team_id
         AND (i.expires_at IS NULL OR i.expires_at >= CURRENT_TIMESTAMP)) THEN
    RAISE EXCEPTION 'Backup history missing or unexpired cross-team invitation requires review';
  END IF;
END $$;

-- Preserve the original rows for review and rollback; no token leaves this database.
CREATE TABLE recovery_stage.cross_team_originals (
  table_name TEXT NOT NULL, row_key TEXT NOT NULL, original_row JSONB NOT NULL,
  PRIMARY KEY(table_name, row_key)
);
INSERT INTO recovery_stage.cross_team_originals
SELECT 'task_activity_logs',x.id::text,to_jsonb(x) FROM task_activity_logs x JOIN projects p ON p.id=x.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND x.team_id<>p.team_id
UNION ALL SELECT 'project_logs',x.id::text,to_jsonb(x) FROM project_logs x JOIN projects p ON p.id=x.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND x.team_id<>p.team_id
UNION ALL SELECT 'project_invitation_links',x.id::text,to_jsonb(x) FROM project_invitation_links x JOIN projects p ON p.id=x.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND x.team_id<>p.team_id
UNION ALL SELECT 'tasks_assignees',x.task_id::text || ':' || x.project_member_id::text,to_jsonb(x)
FROM tasks_assignees x JOIN team_members tm ON tm.id=x.team_member_id JOIN tasks t ON t.id=x.task_id JOIN projects p ON p.id=t.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND tm.team_id<>p.team_id
UNION ALL SELECT 'task_comments',x.id::text,to_jsonb(x)
FROM task_comments x JOIN team_members tm ON tm.id=x.team_member_id JOIN tasks t ON t.id=x.task_id JOIN projects p ON p.id=t.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND tm.team_id<>p.team_id
UNION ALL SELECT 'task_subscribers',x.id::text,to_jsonb(x)
FROM task_subscribers x JOIN team_members tm ON tm.id=x.team_member_id JOIN tasks t ON t.id=x.task_id JOIN projects p ON p.id=t.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND tm.team_id<>p.team_id
UNION ALL SELECT 'task_comment_mentions',x.comment_id::text || ':' || x.mentioned_index::text,to_jsonb(x)
FROM task_comment_mentions x JOIN team_members tm ON tm.id=x.informed_by JOIN task_comments c ON c.id=x.comment_id
JOIN tasks t ON t.id=c.task_id JOIN projects p ON p.id=t.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND tm.team_id<>p.team_id
UNION ALL SELECT 'task_labels',x.task_id::text || ':' || x.label_id::text,to_jsonb(x)
FROM task_labels x JOIN team_labels l ON l.id=x.label_id JOIN tasks t ON t.id=x.task_id JOIN projects p ON p.id=t.project_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND l.team_id<>p.team_id
UNION ALL SELECT 'projects',p.id::text,to_jsonb(p) FROM projects p JOIN clients c ON c.id=p.client_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND c.team_id<>p.team_id;

CREATE TEMP TABLE member_mapping ON COMMIT DROP AS
SELECT old.id old_id, new.id new_id
FROM team_members old JOIN team_members new ON new.user_id=old.user_id
  AND new.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d'
WHERE old.team_id<>'4253ecd8-7eb1-42a3-b067-2d10a69c847d';

CREATE TEMP TABLE assignment_mapping ON COMMIT DROP AS
SELECT a.task_id, a.project_member_id old_project_member_id, map.new_id new_team_member_id,
       target_pm.id new_project_member_id
FROM tasks_assignees a JOIN member_mapping map ON map.old_id=a.team_member_id
JOIN tasks t ON t.id=a.task_id JOIN projects p ON p.id=t.project_id
JOIN project_members target_pm ON target_pm.project_id=p.id AND target_pm.team_member_id=map.new_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d';

DO $$
BEGIN
  IF (SELECT count(*) FROM assignment_mapping) <> 427
     OR EXISTS (SELECT 1 FROM assignment_mapping m JOIN tasks_assignees a
                ON a.task_id=m.task_id AND a.project_member_id=m.new_project_member_id
                WHERE a.project_member_id<>m.old_project_member_id) THEN
    RAISE EXCEPTION 'Assignment mappings changed or conflict';
  END IF;
  IF EXISTS (SELECT 1 FROM recovery_stage.cross_team_originals o
             WHERE o.table_name IN ('task_comments','task_subscribers')
               AND NOT EXISTS (SELECT 1 FROM member_mapping m WHERE m.old_id=(o.original_row->>'team_member_id')::uuid))
     OR EXISTS (SELECT 1 FROM recovery_stage.cross_team_originals o WHERE o.table_name='task_comment_mentions'
               AND NOT EXISTS (SELECT 1 FROM member_mapping m WHERE m.old_id=(o.original_row->>'informed_by')::uuid)) THEN
    RAISE EXCEPTION 'Comment or subscriber lacks an unambiguous member mapping';
  END IF;
END $$;

UPDATE tasks_assignees a SET team_member_id=m.new_team_member_id, project_member_id=m.new_project_member_id
FROM assignment_mapping m WHERE a.task_id=m.task_id AND a.project_member_id=m.old_project_member_id;
UPDATE task_comments x SET team_member_id=m.new_id FROM member_mapping m
WHERE x.team_member_id=m.old_id AND EXISTS (SELECT 1 FROM recovery_stage.cross_team_originals o WHERE o.table_name='task_comments' AND o.row_key=x.id::text);
UPDATE task_subscribers x SET team_member_id=m.new_id FROM member_mapping m
WHERE x.team_member_id=m.old_id AND EXISTS (SELECT 1 FROM recovery_stage.cross_team_originals o WHERE o.table_name='task_subscribers' AND o.row_key=x.id::text);
UPDATE task_comment_mentions x SET informed_by=m.new_id FROM member_mapping m
WHERE x.informed_by=m.old_id AND EXISTS (SELECT 1 FROM recovery_stage.cross_team_originals o WHERE o.table_name='task_comment_mentions' AND o.row_key=x.comment_id::text || ':' || x.mentioned_index::text);

-- Remove only duplicate memberships whose target membership and role are
-- otherwise identical and which no longer own assignment/invitation links.
-- Rate-card conflicts and pending invitations remain for human review.
CREATE TEMP TABLE equivalent_duplicate_memberships ON COMMIT DROP AS
SELECT old.id old_id
FROM project_members old JOIN team_members old_tm ON old_tm.id=old.team_member_id
JOIN projects p ON p.id=old.project_id JOIN member_mapping m ON m.old_id=old_tm.id
JOIN project_members target ON target.project_id=p.id AND target.team_member_id=m.new_id
JOIN roles old_role ON old_role.id=old.role_id JOIN roles new_role ON new_role.id=target.role_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d'
  AND (to_jsonb(old)-ARRAY['id','team_member_id','role_id','created_at'])
    = (to_jsonb(target)-ARRAY['id','team_member_id','role_id','created_at'])
  AND (to_jsonb(old_role)-ARRAY['id','team_id','created_at','updated_at'])
    = (to_jsonb(new_role)-ARRAY['id','team_id','created_at','updated_at'])
  AND NOT EXISTS (SELECT 1 FROM tasks_assignees a WHERE a.project_member_id=old.id)
  AND NOT EXISTS (SELECT 1 FROM invitation_link_usage u WHERE u.project_member_id=old.id);
DO $$ BEGIN
  IF (SELECT count(*) FROM equivalent_duplicate_memberships) <> 1 THEN
    RAISE EXCEPTION 'Equivalent membership count changed; review before merging';
  END IF;
END $$;
INSERT INTO recovery_stage.cross_team_originals
SELECT 'project_members',p.id::text,to_jsonb(p)
FROM project_members p JOIN equivalent_duplicate_memberships m ON m.old_id=p.id;
-- The duplicate is in another team's historical membership context. Avoid
-- recalculating that team's guest flag while removing only the duplicate.
ALTER TABLE project_members DISABLE TRIGGER trigger_sync_team_member_guest_status;
DELETE FROM project_members p USING equivalent_duplicate_memberships m WHERE p.id=m.old_id;
ALTER TABLE project_members ENABLE TRIGGER trigger_sync_team_member_guest_status;

UPDATE task_activity_logs x SET team_id=p.team_id FROM projects p
WHERE x.project_id=p.id AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND x.team_id<>p.team_id;
UPDATE project_logs x SET team_id=p.team_id FROM projects p
WHERE x.project_id=p.id AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND x.team_id<>p.team_id;
-- Leave existing notifications unchanged and do not replay historical ones.
UPDATE project_invitation_links x SET team_id=p.team_id, status='expired' FROM projects p
WHERE x.project_id=p.id AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND x.team_id<>p.team_id;

-- Restore missing project history; its original team IDs remain in the staged rows.
INSERT INTO project_logs
SELECT (jsonb_populate_record(s, jsonb_build_object('team_id', p.team_id))).*
FROM recovery_stage.project_logs s JOIN projects p ON p.id=s.project_id
WHERE NOT EXISTS (SELECT 1 FROM project_logs live WHERE live.id=s.id);

-- Copy labels into the project team rather than modifying another team's label.
CREATE TABLE recovery_stage.cross_team_label_mapping AS
SELECT l.id old_id, COALESCE(target.id, uuid_generate_v4()) new_id, target.id IS NOT NULL reused,
       l.name, l.color_code
FROM team_labels l
LEFT JOIN team_labels target ON target.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d'
  AND lower(target.name)=lower(l.name)
WHERE EXISTS (SELECT 1 FROM task_labels tl JOIN tasks t ON t.id=tl.task_id JOIN projects p ON p.id=t.project_id
              WHERE tl.label_id=l.id AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND l.team_id<>p.team_id);
DO $$
BEGIN
  IF (SELECT count(*) FROM recovery_stage.cross_team_label_mapping) <> 8
     OR EXISTS (SELECT 1 FROM recovery_stage.cross_team_label_mapping m JOIN team_labels l ON l.id=m.new_id
                WHERE m.reused AND l.color_code IS DISTINCT FROM m.color_code)
     OR EXISTS (SELECT 1 FROM recovery_stage.cross_team_label_mapping m JOIN task_labels old ON old.label_id=m.old_id
                JOIN tasks t ON t.id=old.task_id JOIN projects p ON p.id=t.project_id
                JOIN task_labels existing ON existing.task_id=old.task_id AND existing.label_id=m.new_id
                WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d') THEN
    RAISE EXCEPTION 'Label mapping changed, differs in color, or collides';
  END IF;
END $$;
INSERT INTO team_labels(id,name,color_code,team_id)
SELECT new_id,name,color_code,'4253ecd8-7eb1-42a3-b067-2d10a69c847d'
FROM recovery_stage.cross_team_label_mapping WHERE NOT reused;
UPDATE task_labels tl SET label_id=m.new_id FROM recovery_stage.cross_team_label_mapping m, tasks t, projects p
WHERE tl.label_id=m.old_id AND t.id=tl.task_id AND p.id=t.project_id
  AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d';

-- Client records match on their fields and the old client has no contacts,
-- portal access, or client users. Preserve the project before relinking it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clients old JOIN clients target ON target.id='793dfaf0-71f3-4d10-9663-9c9325aef5d3'
                 WHERE old.id='f31d09d1-b52d-4679-a4aa-0b830de1f388'
                   AND (to_jsonb(old)-ARRAY['id','team_id','created_at','updated_at'])
                     = (to_jsonb(target)-ARRAY['id','team_id','created_at','updated_at']))
     OR EXISTS (SELECT 1 FROM client_contacts WHERE client_id='f31d09d1-b52d-4679-a4aa-0b830de1f388')
     OR EXISTS (SELECT 1 FROM client_portal_access WHERE client_id='f31d09d1-b52d-4679-a4aa-0b830de1f388')
     OR EXISTS (SELECT 1 FROM client_users WHERE client_id='f31d09d1-b52d-4679-a4aa-0b830de1f388') THEN
    RAISE EXCEPTION 'Client records or portal dependencies need review';
  END IF;
END $$;
UPDATE projects SET client_id='793dfaf0-71f3-4d10-9663-9c9325aef5d3'
WHERE team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND client_id='f31d09d1-b52d-4679-a4aa-0b830de1f388';

-- Repair the one task whose current status belongs to a different project,
-- but only when the destination project has one status with the same name and category.
CREATE TEMP TABLE cross_project_status_mapping ON COMMIT DROP AS
SELECT t.id task_id, candidate.id new_status_id
FROM tasks t JOIN projects p ON p.id=t.project_id
JOIN task_statuses old ON old.id=t.status_id
JOIN task_statuses candidate ON candidate.project_id=t.project_id
  AND lower(candidate.name)=lower(old.name) AND candidate.category_id=old.category_id
WHERE p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d' AND old.project_id<>t.project_id;
DO $$
BEGIN
  IF (SELECT count(*) FROM cross_project_status_mapping) <> 1 THEN
    RAISE EXCEPTION 'Cross-project task status needs review';
  END IF;
END $$;
INSERT INTO recovery_stage.cross_team_originals
SELECT 'tasks',t.id::text,to_jsonb(t) FROM tasks t JOIN cross_project_status_mapping m ON m.task_id=t.id;
ALTER TABLE tasks DISABLE TRIGGER USER;
UPDATE tasks t SET status_id=m.new_status_id FROM cross_project_status_mapping m WHERE m.task_id=t.id;
ALTER TABLE tasks ENABLE TRIGGER USER;

-- Remaining cross-team project memberships and attachments require access and
-- object-storage decisions and are intentionally left guarded, not guessed.
COMMIT;
