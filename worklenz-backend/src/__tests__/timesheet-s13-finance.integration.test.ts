/**
 * S13: with "reports count approved time only" on, project finance and the finance reports cost and
 * count the approved weeks plus the time that needs no approval, say how much is waiting, and label
 * their exports. "Show all logged time" is for Owners and Admins by role name.
 */
process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

let mockPool: { query: (...args: any[]) => any; connect: () => any } | undefined;
jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: (...args: any[]) => mockPool!.query(...args),
    connect: () => mockPool!.connect(),
  },
}));
jest.mock("../shared/paddle-utils");

import { GINA, HOURS, JO, RANGE, seedApprovedOnly, weekAt } from "../tests/utils/approved-only-fixture";
import { createFullDatabase, FullDatabase } from "../tests/utils/full-database";
import { call, IDS, insertLog } from "../tests/utils/report-harness";
import { sessionOf } from "../tests/utils/report-cases";
import { s13ReportCases } from "../tests/utils/s13-report-cases";
import { getCapabilities } from "../services/timesheets/capabilities.service";

const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;
const RATE = { alpha: 100, beta: 50 };
/** Hours per project: what counts, what waits, everything. */
const ALPHA = { counted: 21, pending: 2.5, all: 26.5 };
const BETA = { counted: 2.5, pending: 4, all: 13.5 };
const COST = { alpha: ALPHA.counted * RATE.alpha, beta: BETA.counted * RATE.beta };
const ADMIN = "00000000-0000-4000-8000-000000000016";

integration("timesheet S13 approved-only finance (database)", () => {
  jest.setTimeout(300000);
  let database: FullDatabase;
  const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);

  beforeAll(async () => {
    database = await createFullDatabase("ts_s13_fin");
    mockPool = database.pool as any;
    await seedApprovedOnly(database.pool);
    await q("UPDATE organizations SET hours_per_day = 8, calculation_method = 'hourly' WHERE id = $1", [IDS.org]);

    const role = (await q("INSERT INTO roles (name, team_id, admin_role) VALUES ('Admin', $1, TRUE) RETURNING id", [IDS.team])).rows[0].id;
    await q("INSERT INTO users (id, name, email, timezone_id) VALUES ($1, 'Ada Admin', 'ada@example.test', (SELECT id FROM timezones WHERE name = 'UTC'))", [ADMIN]);
    await q("INSERT INTO team_members (user_id, team_id, role_id) VALUES ($1, $2, $3)", [ADMIN, IDS.team, role]);

    // One rate per project, and everyone who logged time on it, so a cost is hours times the rate.
    const title = (await q("INSERT INTO job_titles (name, team_id) VALUES ('Developer', $1) RETURNING id", [IDS.team])).rows[0].id;
    const access = (await q("SELECT id FROM project_access_levels LIMIT 1")).rows[0].id;
    for (const [project, rate] of [[IDS.alpha, RATE.alpha], [IDS.beta, RATE.beta]] as const) {
      const card = (await q(
        "INSERT INTO finance_project_rate_card_roles (project_id, job_title_id, rate) VALUES ($1, $2, $3) RETURNING id",
        [project, title, rate])).rows[0].id;
      await q(
        `INSERT INTO project_members (team_member_id, project_access_level_id, project_id, role_id, project_rate_card_role_id)
         SELECT tm.id, $1, $2, $3, $4 FROM team_members tm WHERE tm.user_id = ANY($5::uuid[])`,
        [access, project, IDS.memberRole, card, [IDS.ann, IDS.bob, IDS.lead, GINA, JO]]);
    }
    // Adding a project member recomputes guest status; the fixture's guest stays a guest.
    await q("UPDATE team_members SET is_guest = TRUE WHERE user_id = $1", [GINA]);
    await q(
      `INSERT INTO tasks_assignees (task_id, project_member_id, team_member_id, assigned_by)
       SELECT t.id, pm.id, pm.team_member_id, $1 FROM project_members pm
         JOIN tasks t ON t.project_id = pm.project_id AND t.id = ANY($2::uuid[])`,
      [IDS.owner, [IDS.billableTask, IDS.betaTask]]);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const cases = s13ReportCases(RANGE.from, RANGE.to);
  const run = async (name: string, extra: { params?: object; body?: object; query?: object; user?: object } = {}) => {
    const report = cases.find(c => c.name === name)!;
    const response = await call(report.handler, {
      user: { ...sessionOf("owner"), ...extra.user },
      params: { ...report.req.params, ...extra.params },
      body: { ...report.req.body, ...extra.body },
      query: { ...report.req.query, ...extra.query },
    });
    expect(response.status).toBe(200);
    return response as { status: number; headers: Record<string, string>; body: any };
  };

  const tasksOf = (body: any): any[] => body.body.groups.flatMap((group: any) => group.tasks);
  const sum = (rows: any[], field: string): number => rows.reduce((total, row) => total + row[field], 0);
  const approvedOnly = (pendingHours: number) =>
    ({ applied: true, can_show_all: true, pending_seconds: pendingHours * H });
  const project = (body: any, id: string) => body.body.projects.find((p: any) => p.id === id);
  const setRejectedWeek = (status: string) =>
    q("UPDATE timesheets SET status = $1 WHERE user_id = $2 AND week_start = $3::date", [status, IDS.ann, weekAt(-4)]);

  describe("reconciliation", () => {
    /** The rule, written out again: approved weeks, or time that never needed approval. */
    const COUNTED = `
      (EXISTS (SELECT 1 FROM timesheets ts WHERE ts.user_id = twl.user_id AND ts.status = 'approved'
                  AND twl.created_at >= ts.period_start AND twl.created_at < ts.period_end)
       OR twl.user_id = ANY($1::uuid[])
       OR twl.created_at < $2::timestamptz
       OR (twl.user_id = $3 AND twl.created_at < $4::timestamptz))`;
    const independent = async (projectId: string): Promise<number> => (await q(
      `SELECT COALESCE(SUM(twl.time_spent), 0)::float8 AS seconds FROM task_work_log twl
         JOIN tasks t ON t.id = twl.task_id WHERE t.project_id = $5 AND ${COUNTED}`,
      [[IDS.lead, GINA], `${weekAt(-10)}T00:00:00Z`, JO, `${weekAt(-2)}T00:00:00Z`, projectId])).rows[0].seconds;

    it("project finance actuals are the approved weeks plus the counted time", async () => {
      for (const [projectId, expected, rate] of [[IDS.alpha, ALPHA, RATE.alpha], [IDS.beta, BETA, RATE.beta]] as const) {
        const { body } = await run("finance tasks", { params: { project_id: projectId } });
        const tasks = tasksOf(body);
        expect(sum(tasks, "total_time_logged_seconds")).toBe(await independent(projectId));
        expect(sum(tasks, "total_time_logged_seconds")).toBe(expected.counted * H);
        expect(sum(tasks, "actual_cost_from_logs")).toBe(expected.counted * rate);
        expect(body.approved_only).toEqual(approvedOnly(expected.pending));
      }
    });

    it("the task breakdown and its rate-card totals use the same hours", async () => {
      const { body } = await run("finance task breakdown");
      expect(body.body.task.logged_hours).toBe(ALPHA.counted);
      expect(body.body.task.actual_labor_cost).toBe(COST.alpha);
      expect(sum(body.body.grouped_members, "logged_hours")).toBe(ALPHA.counted);
      expect(sum(body.body.grouped_members, "actual_cost")).toBe(COST.alpha);
      expect(body.approved_only.pending_seconds).toBe(2 * H);
    });

    it("portfolio and budgets agree with the project's Finance tab", async () => {
      const portfolio = (await run("portfolio finance")).body;
      expect(project(portfolio, IDS.alpha).actual_cost).toBe(COST.alpha);
      expect(project(portfolio, IDS.beta).actual_cost).toBe(COST.beta);
      expect(portfolio.approved_only).toEqual(approvedOnly(HOURS.pending));

      const budgets = (await run("budgets")).body;
      expect(project(budgets, IDS.alpha)).toMatchObject({ spent: COST.alpha, logged_hours: ALPHA.counted });
      expect(project(budgets, IDS.beta)).toMatchObject({ spent: COST.beta, logged_hours: BETA.counted });
      expect(budgets.approved_only).toEqual(approvedOnly(HOURS.pending));
    });

    it("billable time and utilization count the same hours as Time Logs", async () => {
      const billable = (await run("billable time")).body;
      expect(billable.body.summary.logged_hours).toBe(HOURS.counted);
      expect(billable.body.total).toBe(billable.body.entries.length);
      expect(sum(billable.body.entries, "hours")).toBe(HOURS.counted);
      expect(billable.approved_only).toEqual(approvedOnly(HOURS.pending));

      const utilization = (await run("utilization")).body;
      expect(sum(utilization.body.members, "total_hours")).toBe(HOURS.counted);
      expect(utilization.approved_only).toEqual(approvedOnly(HOURS.pending));
    });

    it("profitability and forecasts cost approved time and say what is pending", async () => {
      const profitability = (await run("profitability")).body;
      expect(profitability.body.summary.tracked_cost).toBe(COST.alpha + COST.beta);
      expect(profitability.approved_only).toEqual(approvedOnly(HOURS.pending));

      const forecasts = (await run("forecasts")).body;
      const all = (await run("forecasts", { query: { show_all_time: "true" } })).body;
      const historyCost = (body: any) => sum(body.body.chart.filter((m: any) => !m.projected), "cost");
      const expected = (await q(
        `SELECT COALESCE(SUM(twl.time_spent / 3600.0 * CASE t.project_id WHEN $5 THEN ${RATE.alpha} ELSE ${RATE.beta} END), 0)::float8 AS cost
           FROM task_work_log twl JOIN tasks t ON t.id = twl.task_id
          WHERE date_trunc('month', twl.created_at) >= date_trunc('month', CURRENT_DATE) - INTERVAL '2 months' AND ${COUNTED}`,
        [[IDS.lead, GINA], `${weekAt(-10)}T00:00:00Z`, JO, `${weekAt(-2)}T00:00:00Z`, IDS.alpha])).rows[0].cost;
      expect(historyCost(forecasts)).toBeCloseTo(expected);
      expect(historyCost(forecasts)).toBeLessThan(historyCost(all));
      expect(forecasts.approved_only.pending_seconds).toBe(HOURS.pending * H);
    });
  });

  describe("a rejected week", () => {
    afterAll(async () => {
      await setRejectedWeek("rejected");
    });

    it("is left out of cost and rate-card totals until it is approved", async () => {
      const figures = async () => ({
        tasks: sum(tasksOf((await run("finance tasks", { params: { project_id: IDS.beta } })).body), "actual_cost_from_logs"),
        breakdown: (await run("finance task breakdown", { params: { id: IDS.betaTask } })).body.body.task.actual_labor_cost,
        portfolio: project((await run("portfolio finance")).body, IDS.beta).actual_cost,
      });
      const without = COST.beta;
      expect(await figures()).toEqual({ tasks: without, breakdown: without, portfolio: without });

      await setRejectedWeek("approved");
      const restored = without + 7 * RATE.beta;
      expect(await figures()).toEqual({ tasks: restored, breakdown: restored, portfolio: restored });
    });
  });

  describe("exports", () => {
    it("label the project finance file and its first row", async () => {
      const { headers, body } = await run("finance export");
      expect(headers["content-disposition"]).toContain("_Approved-time-only.xlsx");
      expect(body[1][0]).toMatch(/^A1="Approved time only - Finance Data Export/);
    });

    it("label the portfolio file and its first row", async () => {
      const { headers, body } = await run("portfolio finance export");
      expect(headers["content-disposition"]).toContain("-Approved-time-only.xlsx");
      expect(body[1][0]).toBe('A1="Approved time only"');
      expect(body[2][0]).toBe('A2="Project"');
    });

    it("are unlabelled, with all time, when an Owner asks for it", async () => {
      const { headers, body } = await run("portfolio finance export", { query: { show_all_time: "true" } });
      expect(headers["content-disposition"]).not.toContain("Approved");
      expect(body[1][0]).toBe('A1="Project"');
    });
  });

  describe("capabilities", () => {
    const capabilities = () =>
      getCapabilities({ ...sessionOf("owner"), organization_id: IDS.org } as any);

    it("say that reports are approved only, and only while the setting is on", async () => {
      expect((await capabilities()).reportsApprovedOnly).toBe(true);
      await q("UPDATE timesheet_settings SET reports_approved_only = FALSE");
      try {
        expect(await capabilities()).not.toHaveProperty("reportsApprovedOnly");
      } finally {
        await q("UPDATE timesheet_settings SET reports_approved_only = TRUE");
      }
    });
  });

  describe("show all logged time", () => {
    const alphaSeconds = async (user: object) => {
      const { body } = await run("finance tasks", { query: { show_all_time: "true" }, user });
      return { seconds: sum(tasksOf(body), "total_time_logged_seconds"), can: body.approved_only.can_show_all };
    };
    const refused = { seconds: ALPHA.counted * H, can: false };
    const allowed = { seconds: ALPHA.all * H, can: true };

    it("is for the Owner and for the Admin role, by name", async () => {
      expect(await alphaSeconds({})).toEqual(allowed);
      expect(await alphaSeconds({ id: ADMIN, owner: false, is_admin: false })).toEqual(allowed);
    });

    it("is not for a Team Lead, whose session says is_admin", async () => {
      expect(await alphaSeconds({ id: IDS.lead, owner: false, is_admin: true })).toEqual(refused);
    });

    it("is not for a member", async () => {
      expect(await alphaSeconds({ id: IDS.ann, owner: false, is_admin: false })).toEqual(refused);
    });
  });

  /**
   * Completing a sprint archives its done tasks, and project finance keeps them (financeTaskScope).
   * Their time must still pass the approved-time filter.
   */
  describe("done tasks archived by completing their sprint", () => {
    const PARENT = "00000000-0000-4000-8000-000000000090";
    const CHILD = "00000000-0000-4000-8000-000000000091";
    const OTHER = "00000000-0000-4000-8000-000000000092";
    /** Hours on the subtask, one log per rule, all by Ann. */
    const SPRINT = { counted: 4, pending: 2, excluded: 3, all: 9 };
    const parentTask = { params: { project_id: IDS.alpha, parent_task_id: PARENT } };
    let phase: string;
    let status: string;

    beforeAll(async () => {
      status = (await q(
        `INSERT INTO task_statuses (name, project_id, team_id, category_id)
         VALUES ('Done', $1, $2, (SELECT id FROM sys_task_status_categories WHERE is_done LIMIT 1)) RETURNING id`,
        [IDS.alpha, IDS.team])).rows[0].id;
      phase = (await q(
        `INSERT INTO project_phases (name, color_code, project_id, sprint_status)
         VALUES ('Sprint 1', '#1890ff', $1, 'completed') RETURNING id`, [IDS.alpha])).rows[0].id;
      for (const [id, name, taskNo, parent] of [
        [PARENT, "Sprint parent", 90, null], [CHILD, "Sprint child", 91, PARENT], [OTHER, "Archived by hand", 92, null],
      ]) {
        await q(
          `INSERT INTO tasks (id, name, task_no, priority_id, project_id, reporter_id, status_id, billable, archived, sort_order, parent_task_id)
           VALUES ($1, $2, $3, (SELECT id FROM task_priorities LIMIT 1), $4, $5, $6, TRUE, TRUE, $3::bigint, $7)`,
          [id, name, taskNo, IDS.alpha, IDS.owner, status, parent]);
      }
      await q("INSERT INTO task_phase (task_id, phase_id) VALUES ($1, $3), ($2, $3)", [PARENT, CHILD, phase]);
      await q(
        `INSERT INTO tasks_assignees (task_id, project_member_id, team_member_id, assigned_by)
         SELECT $1, pm.id, pm.team_member_id, $2 FROM project_members pm
          WHERE pm.project_id = $3 AND pm.team_member_id = $4`, [CHILD, IDS.owner, IDS.alpha, IDS.annMember]);

      const log = (task: string, week: number, hours: number) =>
        insertLog(database.pool, IDS.ann, task, `${weekAt(week)}T15:00:00Z`, hours);
      await log(CHILD, -6, SPRINT.counted); // approved week
      await log(CHILD, -3, SPRINT.pending); // open, inside the back window
      await log(CHILD, -8, SPRINT.excluded); // open, outside it
      await log(OTHER, -6, 1); // approved week, but the task is not in a completed sprint
    });
    afterAll(async () => {
      const ids = [CHILD, PARENT, OTHER];
      await q("DELETE FROM task_work_log WHERE task_id = ANY($1::uuid[])", [ids]);
      for (const id of ids) await q("DELETE FROM tasks WHERE id = $1", [id]);
      await q("DELETE FROM project_phases WHERE id = $1", [phase]);
      await q("DELETE FROM task_statuses WHERE id = $1", [status]);
    });

    it("the task list keeps them, with approved hours and cost only", async () => {
      const { body } = await run("finance tasks");
      const tasks = tasksOf(body);
      expect(tasks.find(t => t.id === PARENT)).toMatchObject({
        total_time_logged_seconds: SPRINT.counted * H, actual_cost_from_logs: SPRINT.counted * RATE.alpha, sub_tasks_count: 1,
      });
      expect(tasks.find(t => t.id === OTHER)).toBeUndefined();
      expect(sum(tasks, "total_time_logged_seconds")).toBe((ALPHA.counted + SPRINT.counted) * H);
      expect(body.approved_only).toEqual(approvedOnly(ALPHA.pending + SPRINT.pending));
    });

    it("the subtask list counts approved hours and cost only", async () => {
      const { body } = await run("finance subtasks", parentTask);
      expect(body.body).toEqual([expect.objectContaining({
        id: CHILD, total_time_logged_seconds: SPRINT.counted * H, actual_cost_from_logs: SPRINT.counted * RATE.alpha,
      })]);
      expect(body.approved_only).toEqual(approvedOnly(SPRINT.pending));
    });

    it("the task breakdown counts approved hours and cost only", async () => {
      const { body } = await run("finance task breakdown", { params: { id: CHILD } });
      expect(body.body.task).toMatchObject({ logged_hours: SPRINT.counted, actual_labor_cost: SPRINT.counted * RATE.alpha });
      expect(sum(body.body.grouped_members, "logged_hours")).toBe(SPRINT.counted);
      expect(body.approved_only.pending_seconds).toBe(SPRINT.pending * H);
    });

    it("the export counts approved cost only", async () => {
      const { body } = await run("finance export");
      const row = body.find((cells: string[]) => cells[0]?.endsWith('="Sprint parent"'));
      expect(row.find((cell: string) => cell.startsWith("H"))).toMatch(`="${(SPRINT.counted * RATE.alpha).toFixed(2)}"`);
      expect(JSON.stringify(body)).not.toContain("Archived by hand");
    });

    it("all their time is there when an Owner asks for it", async () => {
      const query = { show_all_time: "true" };
      const list = tasksOf((await run("finance tasks", { query })).body);
      expect(list.find(t => t.id === PARENT).total_time_logged_seconds).toBe(SPRINT.all * H);
      const subtasks = (await run("finance subtasks", { ...parentTask, query })).body.body;
      expect(sum(subtasks, "actual_cost_from_logs")).toBe(SPRINT.all * RATE.alpha);
    });
  });
});
