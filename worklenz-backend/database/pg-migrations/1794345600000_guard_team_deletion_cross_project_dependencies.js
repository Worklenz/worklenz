'use strict';

// Team-owned records can remain attached to projects in a different team.
// Guard all known project/task relationships, not just task statuses.
exports.up = (pgm) => {
  pgm.sql(`
    CREATE FUNCTION team_has_cross_project_dependencies(_team_id UUID) RETURNS BOOLEAN
    LANGUAGE plpgsql AS $$
    DECLARE relation RECORD; found_dependency BOOLEAN;
    BEGIN
      -- Direct project- and task-scoped records, including history and files.
      FOR relation IN
        SELECT c.relname AS table_name, a.attname AS scope_column
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname IN ('project_id', 'task_id')
          AND a.atttypid='uuid'::regtype AND NOT a.attisdropped
        JOIN pg_attribute team ON team.attrelid=c.oid AND team.attname='team_id'
          AND team.atttypid='uuid'::regtype AND NOT team.attisdropped
        WHERE n.nspname='public' AND c.relkind IN ('r', 'p')
      LOOP
        IF relation.scope_column='project_id' THEN
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I x JOIN public.projects p ON p.id=x.project_id WHERE x.team_id=$1 AND p.team_id IS DISTINCT FROM $1)', relation.table_name)
            INTO found_dependency USING _team_id;
        ELSE
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I x JOIN public.tasks t ON t.id=x.task_id JOIN public.projects p ON p.id=t.project_id WHERE x.team_id=$1 AND p.team_id IS DISTINCT FROM $1)', relation.table_name)
            INTO found_dependency USING _team_id;
        END IF;
        IF found_dependency THEN RETURN TRUE; END IF;
      END LOOP;

      -- Team members can be referenced indirectly by assignments, project
      -- memberships, comments, subscribers, allocations, and similar records.
      FOR relation IN
        SELECT c.relname AS table_name, a.attname AS member_column,
          CASE WHEN EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid=c.oid AND x.attname='project_id' AND x.atttypid='uuid'::regtype AND NOT x.attisdropped) THEN 'project_id'
               WHEN EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid=c.oid AND x.attname='task_id' AND x.atttypid='uuid'::regtype AND NOT x.attisdropped) THEN 'task_id'
               WHEN EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid=c.oid AND x.attname='comment_id' AND x.atttypid='uuid'::regtype AND NOT x.attisdropped) THEN 'comment_id'
          END AS scope_column
        FROM pg_constraint fk JOIN pg_class c ON c.oid=fk.conrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=fk.conkey[1]
        WHERE fk.contype='f' AND fk.confrelid='public.team_members'::regclass
          AND array_length(fk.conkey,1)=1 AND n.nspname='public'
      LOOP
        IF relation.scope_column IS NULL THEN CONTINUE; END IF;
        IF relation.scope_column='project_id' THEN
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I x JOIN public.team_members tm ON tm.id=x.%I JOIN public.projects p ON p.id=x.project_id WHERE tm.team_id=$1 AND p.team_id IS DISTINCT FROM $1)', relation.table_name, relation.member_column)
            INTO found_dependency USING _team_id;
        ELSIF relation.scope_column='task_id' THEN
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I x JOIN public.team_members tm ON tm.id=x.%I JOIN public.tasks t ON t.id=x.task_id JOIN public.projects p ON p.id=t.project_id WHERE tm.team_id=$1 AND p.team_id IS DISTINCT FROM $1)', relation.table_name, relation.member_column)
            INTO found_dependency USING _team_id;
        ELSE
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I x JOIN public.team_members tm ON tm.id=x.%I JOIN public.task_comments cm ON cm.id=x.comment_id JOIN public.tasks t ON t.id=cm.task_id JOIN public.projects p ON p.id=t.project_id WHERE tm.team_id=$1 AND p.team_id IS DISTINCT FROM $1)', relation.table_name, relation.member_column)
            INTO found_dependency USING _team_id;
        END IF;
        IF found_dependency THEN RETURN TRUE; END IF;
      END LOOP;

      RETURN EXISTS (
        SELECT 1 FROM public.task_labels tl JOIN public.team_labels l ON l.id=tl.label_id
        JOIN public.tasks t ON t.id=tl.task_id JOIN public.projects p ON p.id=t.project_id
        WHERE l.team_id=_team_id AND p.team_id IS DISTINCT FROM _team_id
      ) OR EXISTS (
        SELECT 1 FROM public.cpt_task_statuses s JOIN public.custom_project_templates c ON c.id=s.template_id
        WHERE s.team_id=_team_id AND c.team_id IS DISTINCT FROM _team_id
      ) OR EXISTS (
        SELECT 1 FROM public.cpt_task_labels tl JOIN public.team_labels l ON l.id=tl.label_id
        JOIN public.cpt_tasks t ON t.id=tl.task_id JOIN public.custom_project_templates c ON c.id=t.template_id
        WHERE l.team_id=_team_id AND c.team_id IS DISTINCT FROM _team_id
      ) OR EXISTS (
        SELECT 1 FROM public.projects p JOIN public.clients c ON c.id=p.client_id
        WHERE c.team_id=_team_id AND p.team_id IS DISTINCT FROM _team_id
      ) OR EXISTS (
        SELECT 1 FROM public.projects p JOIN public.project_categories c ON c.id=p.category_id
        WHERE c.team_id=_team_id AND p.team_id IS DISTINCT FROM _team_id
      ) OR EXISTS (
        SELECT 1 FROM public.projects p JOIN public.project_folders f ON f.id=p.folder_id
        WHERE f.team_id=_team_id AND p.team_id IS DISTINCT FROM _team_id
      );
    END;
    $$;

    CREATE OR REPLACE FUNCTION guard_team_external_project_statuses() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF team_has_cross_project_dependencies(OLD.id) THEN
        RAISE EXCEPTION 'Team has records linked to projects in another team'
          USING ERRCODE='23503', CONSTRAINT='team_external_project_statuses_guard';
      END IF;
      RETURN OLD;
    END;
    $$;
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION guard_team_external_project_statuses() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM task_statuses s JOIN projects p ON p.id=s.project_id
                 WHERE s.team_id=OLD.id AND p.team_id IS DISTINCT FROM OLD.id) THEN
        RAISE EXCEPTION 'Team has task statuses belonging to projects in another team'
          USING ERRCODE='23503', CONSTRAINT='team_external_project_statuses_guard';
      END IF;
      RETURN OLD;
    END;
    $$;
    DROP FUNCTION IF EXISTS team_has_cross_project_dependencies(UUID);
  `);
};
