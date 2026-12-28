'use strict';
// Client Portal: what a project shared with one client must not be shown to the next one.
//
// Everything a project shares (tasks, files, milestones, the summary, "Latest update" posts) belongs to the
// project, not to the client. Changing the project's client used to leave all of it shared, with the portal on.
//
//   projects trigger            when a project's client is changed or removed, by any path: the portal is turned off,
//                               shared items become Internal Only again, the old client's people lose their access,
//                               and the client summary moves to the staff-only internal notes
//   tasks trigger               when a task moves to another project: its sharing follows it, and stops if that project
//                               belongs to another client
//   project_client_updates      gains client_id, so a client only reads the updates that were published to them. A
//                               trigger fills it for an older backend that is still running during the deploy
//   client_portal_threads       one discussion per item AND client, so a new client can start their own
//   create/update_project       find the client by the one that was picked or is already set, and never attach a
//                               deleted one (1792195200000 added that rule; 1792750000000 overwrote it)
//
// Projects that lost their client earlier and still have the portal on are reset once. Projects that already moved to
// another client keep their sharing: staff may have reviewed it since. Their existing updates get no client, so no
// client reads them, because nothing says which client each one was written for.
//
// `down` restores the old behaviour but not the sharing that was reset. It fails, changing nothing, if an item now has
// discussions with two clients: the old code picks one of them without looking at the client, so running it on that
// data would show one client's discussion as the other's. Keep this version, or fix forward, in that case.

const OLD_LOOKUP =
  'SELECT id FROM clients WHERE LOWER(name) = LOWER(_client_name) AND team_id = _team_id INTO _client_id;';
const LIVE_LOOKUP =
  'SELECT id FROM clients WHERE LOWER(name) = LOWER(_client_name) AND team_id = _team_id AND deleted_at IS NULL INTO _client_id;';

// The settings form sends the picked client's id with the name it shows, which can be the company name. The id only
// counts while the name still belongs to it. The current client comes next, so saving a project never moves it.
const UPDATE_LOOKUP = `PERFORM set_config('worklenz.actor_user_id', COALESCE(_user_id::TEXT, ''), TRUE);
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
      INTO _client_id;`;

const patchFunction = (name, from, to) => `
  DO $patch$
  DECLARE
    _def  text;
    _from text[] := ARRAY[${from.map(text => `$from$${text}$from$`).join(', ')}];
    _to   text := $to$${to}$to$;
    _text text;
  BEGIN
    IF to_regprocedure('${name}(json)') IS NULL THEN RETURN; END IF;
    _def := pg_get_functiondef(to_regprocedure('${name}(json)'));
    IF position(_to in _def) > 0 THEN RETURN; END IF;
    FOREACH _text IN ARRAY _from LOOP
      IF position(_text in _def) > 0 THEN
        EXECUTE replace(_def, _text, _to);
        RETURN;
      END IF;
    END LOOP;
    RAISE WARNING '${name}(json): client lookup not patched; inspect the function body';
  END
  $patch$;
`;

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
    ALTER TABLE project_client_updates
        ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES clients (id) ON DELETE SET NULL;
    UPDATE project_client_updates u
       SET client_id = p.client_id
      FROM projects p
     WHERE p.id = u.project_id AND u.client_id IS NULL AND p.client_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM client_portal_threads x WHERE x.project_id = p.id AND x.client_id <> p.client_id)
       AND NOT EXISTS (SELECT 1 FROM client_portal_approvals x WHERE x.project_id = p.id AND x.client_id <> p.client_id)
       AND NOT EXISTS (SELECT 1 FROM client_portal_change_requests x WHERE x.project_id = p.id AND x.client_id <> p.client_id)
       AND NOT EXISTS (SELECT 1 FROM client_portal_audit_events x WHERE x.project_id = p.id AND x.client_id <> p.client_id);
    CREATE INDEX IF NOT EXISTS idx_project_client_updates_client
        ON project_client_updates (client_id) WHERE client_id IS NOT NULL;
    COMMENT ON COLUMN project_client_updates.client_id IS
      'The client this update was published to. Only that client reads it.';

    CREATE OR REPLACE FUNCTION client_portal_set_update_client() RETURNS trigger
        LANGUAGE plpgsql AS $fn$
    BEGIN
      SELECT client_id FROM projects WHERE id = NEW.project_id INTO NEW.client_id;
      RETURN NEW;
    END
    $fn$;
    DROP TRIGGER IF EXISTS project_client_updates_set_client ON project_client_updates;
    CREATE TRIGGER project_client_updates_set_client
        BEFORE INSERT ON project_client_updates
        FOR EACH ROW
        WHEN (NEW.client_id IS NULL)
        EXECUTE FUNCTION client_portal_set_update_client();

    DROP INDEX IF EXISTS client_portal_threads_project_uindex;
    DROP INDEX IF EXISTS client_portal_threads_task_uindex;
    DROP INDEX IF EXISTS client_portal_threads_file_uindex;
    CREATE UNIQUE INDEX client_portal_threads_project_uindex
        ON client_portal_threads (project_id, client_id) WHERE context_type = 'project';
    CREATE UNIQUE INDEX client_portal_threads_task_uindex
        ON client_portal_threads (context_task_id, client_id) WHERE context_task_id IS NOT NULL;
    CREATE UNIQUE INDEX client_portal_threads_file_uindex
        ON client_portal_threads (context_file_id, client_id) WHERE context_file_id IS NOT NULL;
  `);

  pgm.sql(`
    -- Turns the portal off and makes everything the project shares Internal Only. Returns what changed.
    CREATE OR REPLACE FUNCTION client_portal_reset_project_sharing(_project_id UUID) RETURNS jsonb
        LANGUAGE plpgsql AS $fn$
    DECLARE
      _portal     INTEGER;
      _summary    INTEGER;
      _phases     INTEGER;
      _tasks      INTEGER;
      _files      INTEGER;
      _milestones INTEGER;
      _users      INTEGER;
    BEGIN
      UPDATE project_client_settings
         SET portal_enabled = FALSE, updated_at = CURRENT_TIMESTAMP
       WHERE project_id = _project_id AND portal_enabled IS TRUE;
      GET DIAGNOSTICS _portal = ROW_COUNT;

      -- Phases used as milestones have no switch of their own: they show whenever the portal is on. Manual
      -- milestones hide them until staff choose the phases again, also when the portal was already off.
      UPDATE project_client_settings
         SET milestone_source = 'manual', updated_at = CURRENT_TIMESTAMP
       WHERE project_id = _project_id AND milestone_source IS DISTINCT FROM 'manual';
      GET DIAGNOSTICS _phases = ROW_COUNT;

      -- The summary was written for the previous client. Keep the text where only staff can read it.
      UPDATE project_client_settings
         SET internal_notes = internal_notes || '<p>Summary shown to the previous client:</p>' || client_summary,
             client_summary = '',
             updated_at = CURRENT_TIMESTAMP
       WHERE project_id = _project_id AND client_summary <> '';
      GET DIAGNOSTICS _summary = ROW_COUNT;

      UPDATE client_portal_task_settings cts
         SET visibility = 'internal', updated_at = CURRENT_TIMESTAMP
        FROM tasks t
       WHERE t.id = cts.task_id AND t.project_id = _project_id AND cts.visibility <> 'internal';
      GET DIAGNOSTICS _tasks = ROW_COUNT;

      UPDATE client_portal_milestones
         SET visibility = 'internal', updated_at = CURRENT_TIMESTAMP
       WHERE project_id = _project_id AND visibility <> 'internal';
      GET DIAGNOSTICS _milestones = ROW_COUNT;

      UPDATE project_files
         SET portal_visibility = 'internal', first_shared_version = NULL
       WHERE project_id = _project_id AND portal_visibility <> 'internal';
      GET DIAGNOSTICS _files = ROW_COUNT;

      DELETE FROM client_contact_project_access WHERE project_id = _project_id;
      GET DIAGNOSTICS _users = ROW_COUNT;

      RETURN jsonb_build_object(
        'portal_was_on', _portal > 0, 'summary_moved', _summary > 0, 'milestone_source_reset', _phases > 0,
        'tasks', _tasks, 'files', _files, 'milestones', _milestones, 'users', _users);
    END
    $fn$;

    CREATE OR REPLACE FUNCTION client_portal_on_project_client_change() RETURNS trigger
        LANGUAGE plpgsql AS $fn$
    DECLARE
      _reset  jsonb;
      _actor  RECORD;
      _client RECORD;
    BEGIN
      -- Deleting a team clears its projects' clients on the way. Everything goes with it.
      IF NOT EXISTS (SELECT 1 FROM teams WHERE id = OLD.team_id) THEN RETURN NULL; END IF;

      _reset := client_portal_reset_project_sharing(OLD.id);
      -- Following the phases is the default, so that reset alone does not mean anything was ever shared.
      IF _reset - 'milestone_source_reset' = '{"portal_was_on": false, "summary_moved": false, "tasks": 0, "files": 0, "milestones": 0, "users": 0}'::jsonb THEN
        RETURN NULL;
      END IF;

      SELECT id, name FROM users
       WHERE id = NULLIF(current_setting('worklenz.actor_user_id', TRUE), '')::uuid INTO _actor;
      -- Not found when the client itself is being deleted.
      SELECT id, COALESCE(NULLIF(TRIM(company_name), ''), name) AS name FROM clients
       WHERE id = OLD.client_id INTO _client;

      INSERT INTO client_portal_audit_events
        (team_id, client_id, project_id, actor_side, actor_user_id, actor_name,
         event_type, event_key, target_type, target_id, target_label, client_name, metadata)
      VALUES
        (OLD.team_id, _client.id, OLD.id, 'internal', _actor.id, COALESCE(_actor.name, 'System'),
         'access', 'Project portal disabled', 'project', OLD.id, NEW.name, _client.name,
         _reset || jsonb_build_object('reason', 'client_changed'));
      RETURN NULL;
    END
    $fn$;

    DROP TRIGGER IF EXISTS projects_client_change_resets_portal ON projects;
    CREATE TRIGGER projects_client_change_resets_portal
        AFTER UPDATE OF client_id ON projects
        FOR EACH ROW
        WHEN (OLD.client_id IS NOT NULL AND OLD.client_id IS DISTINCT FROM NEW.client_id)
        EXECUTE FUNCTION client_portal_on_project_client_change();

    -- Tasks are moved from more than one place in the app, so the rule lives here.
    CREATE OR REPLACE FUNCTION client_portal_on_task_project_change() RETURNS trigger
        LANGUAGE plpgsql AS $fn$
    DECLARE
      _same_client BOOLEAN := TRUE;
    BEGIN
      IF EXISTS (SELECT 1 FROM client_portal_task_settings WHERE task_id = NEW.id) THEN
        -- Held until the move is saved, so the client cannot change without this task being counted. Not
        -- only for tasks that are shared now: one may be getting shared while it moves.
        PERFORM 1 FROM projects WHERE id = NEW.project_id FOR SHARE;
        SELECT old_p.client_id = new_p.client_id
          FROM projects old_p, projects new_p
         WHERE old_p.id = OLD.project_id AND new_p.id = NEW.project_id INTO _same_client;
      END IF;
      UPDATE client_portal_task_settings
         SET project_id = NEW.project_id,
             visibility = CASE WHEN _same_client IS TRUE THEN visibility ELSE 'internal' END,
             updated_at = CURRENT_TIMESTAMP
       WHERE task_id = NEW.id;
      RETURN NULL;
    END
    $fn$;

    DROP TRIGGER IF EXISTS tasks_project_change_updates_portal ON tasks;
    CREATE TRIGGER tasks_project_change_updates_portal
        AFTER UPDATE OF project_id ON tasks
        FOR EACH ROW
        WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id)
        EXECUTE FUNCTION client_portal_on_task_project_change();

    UPDATE client_portal_task_settings cts
       SET project_id = t.project_id
      FROM tasks t
     WHERE t.id = cts.task_id AND cts.project_id <> t.project_id;

    -- The portal can only be turned on for a project with a client, so these lost theirs earlier.
    SELECT client_portal_reset_project_sharing(p.id)
      FROM projects p
      JOIN project_client_settings s ON s.project_id = p.id AND s.portal_enabled IS TRUE
     WHERE p.client_id IS NULL;
  `);

  pgm.sql(patchFunction('create_project', [OLD_LOOKUP], LIVE_LOOKUP));
  pgm.sql(patchFunction('update_project', [OLD_LOOKUP, LIVE_LOOKUP], UPDATE_LOOKUP));
};

/** @type {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(patchFunction('update_project', [UPDATE_LOOKUP], OLD_LOOKUP));
  pgm.sql(patchFunction('create_project', [LIVE_LOOKUP], OLD_LOOKUP));

  pgm.sql(`
    DROP TRIGGER IF EXISTS tasks_project_change_updates_portal ON tasks;
    DROP FUNCTION IF EXISTS client_portal_on_task_project_change();
    DROP TRIGGER IF EXISTS projects_client_change_resets_portal ON projects;
    DROP FUNCTION IF EXISTS client_portal_on_project_client_change();
    DROP FUNCTION IF EXISTS client_portal_reset_project_sharing(UUID);

    DROP INDEX IF EXISTS client_portal_threads_project_uindex;
    DROP INDEX IF EXISTS client_portal_threads_task_uindex;
    DROP INDEX IF EXISTS client_portal_threads_file_uindex;
    CREATE UNIQUE INDEX client_portal_threads_project_uindex
        ON client_portal_threads (project_id) WHERE context_type = 'project';
    CREATE UNIQUE INDEX client_portal_threads_task_uindex
        ON client_portal_threads (context_task_id) WHERE context_task_id IS NOT NULL;
    CREATE UNIQUE INDEX client_portal_threads_file_uindex
        ON client_portal_threads (context_file_id) WHERE context_file_id IS NOT NULL;

    DROP TRIGGER IF EXISTS project_client_updates_set_client ON project_client_updates;
    DROP FUNCTION IF EXISTS client_portal_set_update_client();
    DROP INDEX IF EXISTS idx_project_client_updates_client;
    ALTER TABLE project_client_updates DROP COLUMN IF EXISTS client_id;
  `);
};
