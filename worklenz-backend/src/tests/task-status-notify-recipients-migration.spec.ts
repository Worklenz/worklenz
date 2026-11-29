import fs from "fs";
import path from "path";

interface Migration {
  up: (builder: { sql: (statement: string) => void }) => Promise<void>;
  down: (builder: { sql: (statement: string) => void }) => Promise<void>;
}

const migrationPath = path.resolve(
  __dirname,
  "../../database/pg-migrations/1795471734830_notify_task_subscribers_on_status_change.js"
);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration = require(migrationPath) as Migration;
const freshInstallSql = fs.readFileSync(
  path.resolve(__dirname, "../../database/sql/4_functions.sql"),
  "utf8"
);
const tasksControllerSource = fs.readFileSync(
  path.resolve(__dirname, "../controllers/tasks-controller.ts"),
  "utf8"
);
const freshTriggerSql = fs.readFileSync(
  path.resolve(__dirname, "../../database/sql/triggers.sql"),
  "utf8"
);

async function upSql() {
  const statements: string[] = [];
  await migration.up({sql: statement => statements.push(statement)});
  return statements.join("\n");
}

function functionSql(source: string, name: string) {
  const start = source.indexOf(`CREATE OR REPLACE FUNCTION ${name}`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = source.indexOf("$$;", start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

function expectRecipientsInsideStatusTransitionGuard(handlerSql: string) {
  const guardStart = handlerSql.indexOf("IF (_previous_status_id IS DISTINCT FROM _status_id)");
  const guardEnd = handlerSql.indexOf("END IF;", guardStart);
  const recipientLookup = handlerSql.indexOf("SELECT get_task_notify_recipients(_task_id, NOT _is_new_status_done) INTO _members;");

  expect(guardStart).toBeGreaterThanOrEqual(0);
  expect(guardEnd).toBeGreaterThan(guardStart);
  expect(recipientLookup).toBeGreaterThan(guardStart);
  expect(recipientLookup).toBeLessThan(guardEnd);
}

describe("1795471734830_notify_task_subscribers_on_status_change", () => {
  it("excludes a subscriber removed from the project in both SQL definitions", async () => {
    const sql = await upSql();

    for (const source of [sql, freshInstallSql]) {
      const recipientSql = functionSql(source, "get_task_notify_recipients");
      expect(recipientSql).toContain("INNER JOIN project_members pm");
      expect(recipientSql).toContain("pm.team_member_id = tm.id");
      expect(recipientSql).toContain("pm.project_id = (SELECT project_id FROM tasks WHERE id = _task_id)");
      expect(recipientSql).not.toContain("LEFT JOIN project_members pm");
    }
  });

  it("applies the task-visibility rule before admitting a subscriber", async () => {
    const sql = await upSql();

    for (const source of [sql, freshInstallSql]) {
      const recipientSql = functionSql(source, "get_task_notify_recipients");
      const visibilitySql = functionSql(source, "can_team_member_view_task");

      expect(recipientSql).toContain("AND can_team_member_view_task(_task_id, tm.id)");
      expect(visibilitySql).toContain("restrict_tasks_to_assignee");
      expect(visibilitySql).toContain("('Owner', 'Admin', 'Team Lead')");
      expect(visibilitySql).toContain("('GUEST', 'PROJECT_MANAGER')");
      expect(visibilitySql).toContain("ta.task_id = _task_id");
      expect(visibilitySql).toContain("st.parent_task_id = _task_id");
    }
  });

  it("returns recipients only inside the real status-transition branch", async () => {
    const sql = await upSql();

    for (const source of [sql, freshInstallSql]) {
      const handlerSql = functionSql(source, "handle_on_task_status_change");
      expectRecipientsInsideStatusTransitionGuard(handlerSql);
      expect(handlerSql).toContain("PERFORM 1 FROM tasks WHERE id = _task_id FOR UPDATE;");
      expect(handlerSql).toContain("'members', COALESCE(_members, '[]'::JSON)");
      expect(handlerSql).not.toContain("'members', COALESCE(get_task_notify_recipients(_task_id), '[]'::JSON)");
    }
  });

  it("reads the pre-update status before update_task in grouped status updates", () => {
    const methodStart = tasksControllerSource.indexOf("public static async updateTaskGroup");
    const methodEnd = tasksControllerSource.indexOf("@HandleExceptions()", methodStart);
    expect(methodStart).toBeGreaterThanOrEqual(0);
    expect(methodEnd).toBeGreaterThan(methodStart);

    const method = tasksControllerSource.slice(methodStart, methodEnd);
    const beginPosition = method.indexOf("await client.query(\"BEGIN\");");
    const notifyPosition = method.indexOf("await this.getTaskStatusChange(userId, taskId, group_value, client);");
    const updatePosition = method.indexOf("await client.query(updateTaskQ");
    const commitPosition = method.indexOf("await client.query(\"COMMIT\");");

    expect(beginPosition).toBeGreaterThanOrEqual(0);
    expect(notifyPosition).toBeGreaterThan(beginPosition);
    expect(updatePosition).toBeGreaterThan(notifyPosition);
    expect(commitPosition).toBeGreaterThan(updatePosition);
    expect(method).toContain("await client.query(\"ROLLBACK\");");
  });

  it("keeps Done transitions single-owner without dropping assignee notifications", async () => {
    const sql = await upSql();

    for (const source of [sql, freshInstallSql]) {
      const recipientSql = functionSql(source, "get_task_notify_recipients");
      const handlerSql = functionSql(source, "handle_on_task_status_change");

      expect(recipientSql).toContain("_include_subscribers boolean DEFAULT true");
      expect(recipientSql).toContain("AND _include_subscribers");
      expect(recipientSql).not.toContain("subscriber_filter");
      expect(handlerSql).toContain("SELECT get_task_notify_recipients(_task_id, NOT _is_new_status_done) INTO _members;");
    }
  });

  it("marks producer-driven Done transitions so the completion listener does not duplicate assignee in-app notifications", async () => {
    const sql = await upSql();

    for (const source of [sql, freshInstallSql]) {
      const handlerSql = functionSql(source, "handle_on_task_status_change");
      const triggerSql = functionSql(source, "tasks_task_subscriber_notify_done_trigger");

      expect(handlerSql).toContain("set_config('worklenz.status_change_producer', 'on', true)");
      expect(triggerSql).toContain("'status_change_in_app'");
      expect(triggerSql).toContain("current_setting('worklenz.status_change_producer', true)");
    }
    expect(freshTriggerSql).toContain("'status_change_in_app'");
    expect(freshTriggerSql).toContain("current_setting('worklenz.status_change_producer', true)");
  });

  it("rolls back both helper functions with their full signatures", async () => {
    const statements: string[] = [];
    await migration.down({sql: statement => statements.push(statement)});

    const downSql = statements.join("\n");
    expect(downSql).toContain("DROP FUNCTION IF EXISTS get_task_notify_recipients(uuid, boolean);");
    expect(downSql).toContain("DROP FUNCTION IF EXISTS can_team_member_view_task(uuid, uuid);");
  });
});
