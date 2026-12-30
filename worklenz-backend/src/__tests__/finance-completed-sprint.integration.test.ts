import { randomUUID } from "crypto";
import { Client } from "pg";
import db from "../config/db";
import FinanceOverviewController from "../controllers/finance-overview-controller";
import FinanceReportsController from "../controllers/finance-reports-controller";
import ProjectfinanceController from "../controllers/project-finance-controller";
import { getBudgetTrackingSeries } from "../services/reporting-analytics/budget-tracking.service";
import { getProjectHealthSeries } from "../services/reporting-analytics/project-health.service";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../redis/analytics-cache", () => ({
  ...jest.requireActual("../redis/analytics-cache"),
  getAnalyticsCache: jest.fn().mockResolvedValue(null),
  setAnalyticsCache: jest.fn().mockResolvedValue({ lastUpdatedAt: new Date().toISOString() }),
}));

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

  it("counts the same tasks in portfolio finance, finance reports and analytics", async () => {
    const open = await task("open", { status: ids.todo, archived: false, fixedCost: 1 });
    const sprintDone = await task("sprint done", { status: ids.done, archived: true, fixedCost: 10, inSprint: true });
    const byHand = await task("archived by hand", { status: ids.done, archived: true, fixedCost: 1000 });
    for (const taskId of [sprintDone, byHand]) {
      await client.query("INSERT INTO task_work_log (task_id, user_id, time_spent) VALUES ($1, $2, 3600)", [taskId, ids.user]);
    }
    expect(open).toBeDefined();

    // Make the tester a team member billed at 100 an hour on this project.
    const role = await insert("INSERT INTO roles (name, team_id) VALUES ('Member', $1)", [ids.team]);
    const teamMember = await insert("INSERT INTO team_members (user_id, team_id, role_id) VALUES ($1, $2, $3)", [ids.user, ids.team, role]);
    const jobTitle = await insert("INSERT INTO job_titles (name, team_id) VALUES ('Engineer', $1)", [ids.team]);
    const rateCard = await insert(
      "INSERT INTO finance_project_rate_card_roles (project_id, job_title_id, rate) VALUES ($1, $2, 100)",
      [projectId, jobTitle]
    );
    await client.query(
      `INSERT INTO project_members (team_member_id, project_id, role_id, project_access_level_id, project_rate_card_role_id)
       VALUES ($1, $2, $3, (SELECT id FROM project_access_levels LIMIT 1), $4)`,
      [teamMember, projectId, role, rateCard]
    );
    await client.query("UPDATE projects SET budget = 222 WHERE id = $1", [projectId]);

    const call = async (handler: (req: any, res: any) => Promise<unknown>) => {
      const res = createMockResponse();
      await handler(createMockRequest({ user: { id: ids.user, team_id: ids.team }, query: {} }), res);
      expect(res.body).toMatchObject({ done: true });
      return res.body.body;
    };

    const portfolio = await call(FinanceOverviewController.getPortfolioFinance);
    expect(portfolio.projects[0]).toMatchObject({ fixed_cost: 11, time_based_cost: 100 });

    const fixedCosts = await call(FinanceOverviewController.getTeamFixedCosts);
    expect(fixedCosts.items.map((item: { task_name: string }) => item.task_name).sort()).toEqual(["open", "sprint done"]);

    const budgets = await call(FinanceReportsController.getBudgets);
    expect(budgets.projects[0]).toMatchObject({ spent: 111, logged_hours: 1 });

    const billable = await call(FinanceReportsController.getBillableTime);
    expect(billable.summary).toMatchObject({ logged_hours: 1 });

    const utilization = await call(FinanceReportsController.getUtilization);
    expect(utilization.members).toEqual([expect.objectContaining({ total_hours: 1 })]);
    const profitability = await call(FinanceReportsController.getProfitability);
    expect(profitability.summary).toMatchObject({ tracked_cost: 111 });
    const forecasts = await call(FinanceReportsController.getForecasts);
    const actuals = forecasts.chart.filter((month: { projected: boolean }) => !month.projected);
    expect(actuals[actuals.length - 1]).toMatchObject({ cost: 100 });

    const filters = {
      projectIds: [projectId],
      teamIds: [ids.team],
      memberIds: [],
      healthIds: [],
      sessionTeamId: ids.team,
      dateFrom: "2000-01-01",
      dateTo: "2100-01-01",
    };
    const tracking = await getBudgetTrackingSeries(filters as any);
    expect(tracking.projects[0]).toMatchObject({ spent: 111 });
    const health = await getProjectHealthSeries(filters as any);
    expect(health.projects).toEqual([expect.objectContaining({ budget_used_pct: 50 })]);
  });
});
