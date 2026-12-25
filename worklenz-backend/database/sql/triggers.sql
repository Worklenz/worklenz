-- Lowercase email
CREATE OR REPLACE FUNCTION lower_email() RETURNS TRIGGER AS
$$
DECLARE
BEGIN

    IF (is_null_or_empty(NEW.email) IS FALSE)
    THEN
        NEW.email = LOWER(TRIM(NEW.email));
    END IF;

    RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS users_email_lower ON users;
CREATE TRIGGER users_email_lower
    BEFORE INSERT OR UPDATE
    ON users
EXECUTE FUNCTION lower_email();

DROP TRIGGER IF EXISTS email_invitations_email_lower ON email_invitations;
CREATE TRIGGER email_invitations_email_lower
    BEFORE INSERT OR UPDATE
    ON email_invitations
EXECUTE FUNCTION lower_email();
-- Lowercase email

-- Set task completed date
CREATE OR REPLACE FUNCTION task_status_change_trigger_fn() RETURNS TRIGGER AS
$$
DECLARE
BEGIN
    IF EXISTS(SELECT 1
              FROM sys_task_status_categories
              WHERE id = (SELECT category_id FROM task_statuses WHERE id = NEW.status_id)
                AND is_done IS TRUE)
    THEN
        NEW.completed_at = CURRENT_TIMESTAMP;
    ELSE
        NEW.completed_at = NULL;
    END IF;

    RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER tasks_status_id_change
    BEFORE UPDATE OF status_id
    ON tasks
    FOR EACH ROW
    WHEN (OLD.status_id IS DISTINCT FROM new.status_id)
EXECUTE FUNCTION task_status_change_trigger_fn();
-- Set task completed date

-- Insert notification settings for new team members
CREATE OR REPLACE FUNCTION notification_settings_insert_trigger_fn() RETURNS TRIGGER AS
$$
DECLARE
BEGIN

    IF (NOT EXISTS(SELECT 1 FROM notification_settings WHERE team_id = NEW.team_id AND user_id = NEW.user_id)) AND
       (is_null_or_empty(NEW.user_id) IS FALSE) AND (EXISTS(SELECT 1 FROM users WHERE id = NEW.user_id))
    THEN
        INSERT INTO notification_settings (popup_notifications_enabled, show_unread_items_count, user_id,
                                           team_id)
        VALUES (TRUE, TRUE, NEW.user_id, NEW.team_id);
    END IF;

    RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS insert_notification_settings ON team_members;
CREATE TRIGGER insert_notification_settings
    AFTER INSERT
    ON team_members
    FOR EACH ROW
EXECUTE FUNCTION notification_settings_insert_trigger_fn();
-- Insert notification settings for new team members

-- Delete notification settings when removing team members
CREATE OR REPLACE FUNCTION notification_settings_delete_trigger_fn() RETURNS TRIGGER AS
$$
DECLARE
BEGIN
    DELETE FROM notification_settings WHERE user_id = OLD.user_id AND team_id = OLD.team_id;
    RETURN OLD;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS remove_notification_settings ON team_members;
CREATE TRIGGER remove_notification_settings
    BEFORE DELETE
    ON team_members
    FOR EACH ROW
EXECUTE FUNCTION notification_settings_delete_trigger_fn();
-- Delete notification settings when removing team members

-- Set task updated at
CREATE OR REPLACE FUNCTION set_task_updated_at_trigger_fn() RETURNS TRIGGER AS
$$
DECLARE
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE TRIGGER set_task_updated_at
    BEFORE UPDATE
    ON tasks
    FOR EACH ROW
EXECUTE FUNCTION set_task_updated_at_trigger_fn();
-- Set task updated at

-- Update project tasks counter
CREATE OR REPLACE FUNCTION update_project_tasks_counter_trigger_fn() RETURNS TRIGGER AS
$$
DECLARE
BEGIN

    UPDATE projects SET tasks_counter = (tasks_counter + 1) WHERE id = NEW.project_id;
    NEW.task_no = (SELECT tasks_counter FROM projects WHERE id = NEW.project_id);

    RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS projects_tasks_counter_trigger ON tasks;
CREATE TRIGGER projects_tasks_counter_trigger
    BEFORE INSERT
    ON tasks
    FOR EACH ROW
EXECUTE FUNCTION update_project_tasks_counter_trigger_fn();
-- Update project tasks counter

-- Set default project priority
CREATE OR REPLACE FUNCTION set_project_default_priority_trigger_fn() RETURNS TRIGGER AS
$$
DECLARE
BEGIN
    IF NEW.priority_id IS NULL
    THEN
        SELECT id
        FROM task_priorities
        WHERE name = 'Medium'
        LIMIT 1
        INTO NEW.priority_id;
    END IF;

    RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS projects_default_priority_trigger ON projects;
CREATE TRIGGER projects_default_priority_trigger
    BEFORE INSERT OR UPDATE OF priority_id
    ON projects
    FOR EACH ROW
EXECUTE FUNCTION set_project_default_priority_trigger_fn();
-- Set default project priority

-- Task status change trigger
CREATE OR REPLACE FUNCTION tasks_task_subscriber_notify_done_trigger() RETURNS TRIGGER AS
$$
DECLARE
BEGIN
    IF (EXISTS(SELECT 1
               FROM sys_task_status_categories
               WHERE id = (SELECT category_id FROM task_statuses WHERE id = NEW.status_id)
                 AND is_done IS TRUE))
    THEN
        PERFORM pg_notify('db_task_status_changed', json_build_object(
                'task_id', NEW.id,
                'status_change_in_app', COALESCE(current_setting('worklenz.status_change_producer', true), 'off') = 'on'
            )::text);
    END IF;

    RETURN NEW;
END
$$ LANGUAGE plpgsql;


CREATE OR REPLACE TRIGGER tasks_task_subscriber_notify_done
    BEFORE UPDATE OF status_id
    ON tasks
    FOR EACH ROW
    WHEN (OLD.status_id IS DISTINCT FROM NEW.status_id)
EXECUTE FUNCTION tasks_task_subscriber_notify_done_trigger();
-- Task status change trigger

-- Record that a consumed invitation changed the organization's seat usage.
CREATE OR REPLACE FUNCTION request_seat_reevaluation() RETURNS TRIGGER
    LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS
$$
BEGIN
  INSERT INTO seat_reevaluation_requests (owner_id)
  SELECT t.user_id
  FROM team_members tm
  JOIN teams t ON t.id = tm.team_id
  WHERE tm.id = OLD.team_member_id AND tm.user_id IS NOT NULL
  ON CONFLICT (owner_id) DO UPDATE SET requested_at = CLOCK_TIMESTAMP();
  RETURN OLD;
END
$$;

DROP TRIGGER IF EXISTS email_invitations_request_seat_reevaluation ON email_invitations;
CREATE TRIGGER email_invitations_request_seat_reevaluation
    AFTER DELETE ON email_invitations
    FOR EACH ROW EXECUTE FUNCTION request_seat_reevaluation();
