import { randomUUID } from "crypto";
import { Client } from "pg";
import db from "../config/db";
import ProjectfinanceController from "../controllers/project-finance-controller";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

// Needs a fully migrated Worklenz database. Each test runs in a transaction that is rolled back.
const integration = process.env.TEST_FINANCE_DATABASE_URL ? describe : describe.skip;

integration("project finance after a sprint is completed", () => {
  let client: Client;
  let projectId: string;
  let sprintId: string;
  let ids: { todo: string; done: string; priority: string; user: string; team: string };

  const insert = async (sql: string, params: unknown[] = []): Promise<string> =>
    (await client.query(`${sql} RETURNING id`, params)).rows[0].id;

  const task = async (name: string, options: {
    status: string; archived: boolean; fixedCost: number; parent?: string; inSprint?: boolean;
  }) => {
    const id = await insert(
      `INSERT INTO tasks (name, task_no, priority_id, project_id, reporter_id, status_id, archived, fixed_cost, parent_task_id)
       VALUES ($1, (SELECT COUNT(*) + 1 FROM tasks WHERE project_id = $3), $2, $3, $4, $5, $6, $7, $8)`,
      [name, ids.priority, projectId, ids.user, options.status, options.archived, options.fixedCost, options.parent ?? null]
    );
    if (options.inSprint) {
      await client.query("INSERT INTO task_phase (task_id, phase_id) VALUES ($1, $2)", [id, sprintId]);
    }
    return id;
  };

  const tasksOf = async (billableFilter = "all") => {
    const res = createMockResponse();
    await ProjectfinanceController.getTasks(
      createMockRequest({ params: { project_id: projectId }, query: { billable_filter: billableFilter } }),
      res
    );
    expect(res.body).toMatchObject({ done: true });
    return res.body.body.groups.flatMap((group: { tasks: unknown[] }) => group.tasks) as {
      id: string; name: string; fixed_cost: number; sub_tasks_count: number;
    }[];
  };

  beforeAll(async () => {
    client = new Client({ connectionString: process.env.TEST_FINANCE_DATABASE_URL });
    await client.connect();
    (db.query as jest.Mock).mockImplementation((sql, params) => client.query(sql, params));
  });

  beforeEach(async () => {
    await client.query("BEGIN");
    const timezone = (await client.query("SELECT id FROM timezones LIMIT 1")).rows[0].id;
    const user = await insert("INSERT INTO users (name, email, timezone_id) VALUES ('Finance Tester', $1, $2)",
      [`finance-${randomUUID()}@example.com`, timezone]);
    const organization = await insert("INSERT INTO organizations (organization_name, user_id) VALUES ('Finance org', $1)", [user]);
    const team = await insert("INSERT INTO teams (name, user_id, organization_id) VALUES ('Finance team', $1, $2)", [user, organization]);
    projectId = await insert(
      `INSERT INTO projects (name, key, team_id, owner_id, status_id, priority_id)
       VALUES ('Software', 'SW', $1, $2, (SELECT id FROM sys_project_statuses LIMIT 1), (SELECT id FROM sys_project_priorities LIMIT 1))`,
      [team, user]
    );
    const status = (column: string) => insert(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id)
       VALUES ($1, $2, $3, (SELECT id FROM sys_task_status_categories WHERE ${column} IS TRUE LIMIT 1))`,
      [column, projectId, team]
    );
    ids = {
      todo: await status("is_todo"),
      done: await status("is_done"),
      priority: (await client.query("SELECT id FROM task_priorities LIMIT 1")).rows[0].id,
      user,
      team,
    };
    sprintId = await insert(
      "INSERT INTO project_phases (name, color_code, project_id, sprint_status) VALUES ('Sprint 1', '#1890ff', $1, 'completed')",
      [projectId]
    );
  });

  afterEach(async () => {
    await client.query("ROLLBACK");
  });

  afterAll(async () => {
    await client.end();
  });

  it("keeps done issues archived by sprint completion and leaves other archived tasks out", async () => {
    await task("open", { status: ids.todo, archived: false, fixedCost: 1 });
    await task("sprint done", { status: ids.done, archived: true, fixedCost: 10, inSprint: true });
    await task("sprint unfinished, archived", { status: ids.todo, archived: true, fixedCost: 100, inSprint: true });
    await task("done, archived outside a sprint", { status: ids.done, archived: true, fixedCost: 1000 });

    const tasks = await tasksOf();

    expect(tasks.map(t => t.name).sort()).toEqual(["open", "sprint done"]);
    expect(tasks.reduce((total, t) => total + t.fixed_cost, 0)).toBe(11);
  });

  it("rolls archived sub-tasks into their parent and lists them when expanded", async () => {
    const parent = await task("parent", { status: ids.done, archived: true, fixedCost: 0, inSprint: true });
    await task("child", { status: ids.done, archived: true, fixedCost: 5, parent, inSprint: true });

    const [row] = await tasksOf();
    expect(row).toMatchObject({ name: "parent", fixed_cost: 5, sub_tasks_count: 1 });

    const res = createMockResponse();
    await ProjectfinanceController.getSubTasks(
      createMockRequest({ params: { project_id: projectId, parent_task_id: parent }, query: { billable_filter: "all" } }),
      res
    );
    expect(res.body.body).toEqual([expect.objectContaining({ name: "child", fixed_cost: 5 })]);
  });
});
