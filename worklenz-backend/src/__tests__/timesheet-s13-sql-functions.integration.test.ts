/**
 * S13: the SQL functions behind reports take `_excluded_log_ids`. Not passed (or NULL) they answer as
 * before (the setting-off suite holds that against its snapshot); passed, those logs are left out.
 * The Project Insights reports pass the logs the S12 filter does not count.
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

import { getProjectExclusions, resolveReportApproval } from "../services/timesheets/approved-time.service";
import { HOURS, RANGE, seedApprovedOnly } from "../tests/utils/approved-only-fixture";
import { createFullDatabase, FullDatabase } from "../tests/utils/full-database";
import { call, IDS } from "../tests/utils/report-harness";
import { sessionOf } from "../tests/utils/report-cases";
import { callSqlFunction, s13ReportCases, SQL_FUNCTION_CALLS } from "../tests/utils/s13-report-cases";

const migration = require("../../database/pg-migrations/1796700009000_timesheet_report_functions_approved_only");

const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;
/** Alpha's share of the S12 fixture, in hours. */
const ALPHA = { counted: 21, pending: 2.5, all: 26.5 };

integration("timesheet S13 report functions (database)", () => {
  jest.setTimeout(300000);
  let database: FullDatabase;

  beforeAll(async () => {
    database = await createFullDatabase("ts_s13_fn");
    mockPool = database.pool as any;
    await seedApprovedOnly(database.pool);
    await database.pool.query("UPDATE users SET active_team = $1", [IDS.team]);
    const access = (await database.pool.query("SELECT id FROM project_access_levels LIMIT 1")).rows[0].id;
    const member = (await database.pool.query(
      `INSERT INTO project_members (team_member_id, project_access_level_id, project_id, role_id)
       VALUES ($1, $2, $3, $4) RETURNING id`, [IDS.annMember, access, IDS.alpha, IDS.memberRole])).rows[0].id;
    await database.pool.query(
      "INSERT INTO tasks_assignees (task_id, project_member_id, team_member_id, assigned_by) VALUES ($1, $2, $3, $4)",
      [IDS.billableTask, member, IDS.annMember, IDS.owner]);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const cases = s13ReportCases(RANGE.from, RANGE.to);
  const insights = async (name: string, extra: { body?: object; query?: object } = {}) => {
    const report = cases.find(c => c.name === name)!;
    const response = await call(report.handler, {
      user: sessionOf("owner"),
      params: report.req.params ?? {},
      body: { ...report.req.body, ...extra.body },
      query: { ...report.req.query, ...extra.query },
    });
    expect(response.status).toBe(200);
    return response.body as any;
  };

  const uncounted = async () => {
    const approval = await resolveReportApproval({ user: sessionOf("owner") });
    const lists = await Promise.all([IDS.alpha, IDS.beta].map(projectId => getProjectExclusions(approval, { projectId })));
    return lists.flatMap(list => list.excludedLogIds ?? []);
  };

  const signatures = async () => (await database.pool.query(
    `SELECT p.proname, pg_get_functiondef(p.oid) AS definition FROM pg_proc p
      WHERE p.proname = ANY($1::text[]) ORDER BY p.proname`,
    [[...SQL_FUNCTION_CALLS.map(f => f.name), "get_single_task"]])).rows;

  it("has one definition of each, and leaves get_single_task alone", async () => {
    const rows = await signatures();
    expect(rows.map(r => r.proname).sort()).toEqual([...SQL_FUNCTION_CALLS.map(f => f.name), "get_single_task"].sort());
    for (const row of rows) {
      expect(row.definition.includes("_excluded_log_ids")).toBe(row.proname !== "get_single_task");
    }
  });

  it.each(SQL_FUNCTION_CALLS.map(f => f.name))("%s: NULL is the same as not passing it", async name => {
    const { params } = SQL_FUNCTION_CALLS.find(f => f.name === name)!;
    const without = await callSqlFunction(database.pool, name, params);
    expect(await callSqlFunction(database.pool, name, [...params, null])).toEqual(without);
    expect(await callSqlFunction(database.pool, name, [...params, []])).toEqual(without);
  });

  it("leaves the excluded logs out of every function's figure", async () => {
    const excluded = await uncounted();
    const run = (name: string, ids: string[] | null) =>
      callSqlFunction(database.pool, name, [...SQL_FUNCTION_CALLS.find(f => f.name === name)!.params, ids]) as Promise<any>;

    expect((await run("get_project_overview_data", null)).time_spent_sum).toBe(ALPHA.all * H);
    expect((await run("get_project_overview_data", excluded)).time_spent_sum).toBe(ALPHA.counted * H);

    expect((await run("get_reporting_projects_stats", null)).total_logged).toBe(HOURS.all * H);
    expect((await run("get_reporting_projects_stats", excluded)).total_logged).toBe(HOURS.counted * H);

    // Ann's assigned task is Wireframes; the function sums that task's logs.
    const overlogged = async (ids: string[] | null) => (await run("get_tasks_by_project_member", ids))[0].overlogged_time;
    expect(await overlogged(null)).toBe((26 - 10) * H);
    expect(await overlogged(excluded)).toBe((21 - 10) * H);

    const recent = async (ids: string[] | null) => {
      const rows = await run("get_reporting_member_recently_logged_tasks", ids);
      return rows.reduce((total: number, row: any) => total + row.logged_time, 0);
    };
    expect(await recent(excluded)).toBeLessThan(await recent(null));

    await database.pool.query("UPDATE projects SET end_date = $2 WHERE id = $1", [IDS.alpha, `${RANGE.from}T00:00:00Z`]);
    expect((await run("get_project_deadline_tasks", null)).deadline_logged_hours).toBe(ALPHA.all * H);
    expect((await run("get_project_deadline_tasks", excluded)).deadline_logged_hours).toBe(ALPHA.counted * H);
  });

  describe("Project Insights with the setting on", () => {
    it("overview and deadline count approved time and say what is pending", async () => {
      const overview = await insights("insights overview");
      expect(overview.body.time_spent_sum).toBe(ALPHA.counted * H);
      expect(overview.approved_only).toEqual({ applied: true, can_show_all: true, pending_seconds: ALPHA.pending * H });
      const deadline = await insights("insights deadline");
      expect(deadline.body.deadline_logged_hours).toBe(ALPHA.counted * H);
    });

    it("member tasks and overlogged tasks count approved time", async () => {
      const member = await insights("insights member tasks");
      expect(member.body[0].overlogged_time).toBe("11h 0m");
      expect(member.approved_only.pending_seconds).toBe(2 * H);
      const overlogged = await insights("insights overlogged tasks");
      const wireframes = overlogged.body.find((task: any) => task.id === IDS.billableTask);
      expect(Number(wireframes.overlogged_time)).toBe((21 - 10) * H);
    });

    it("shows all logged time to an Owner who asks", async () => {
      const overview = await insights("insights overview", { query: { show_all_time: "true" } });
      expect(overview.body.time_spent_sum).toBe(ALPHA.all * H);
      expect(overview.approved_only.applied).toBe(false);
    });
  });

  describe("migration", () => {
    const run = async (direction: "up" | "down") => {
      const statements: string[] = [];
      migration[direction]({ sql: (sql: string) => statements.push(sql) });
      for (const sql of statements) await database.pool.query(sql);
    };

    it("goes down to the old signatures and up again", async () => {
      const before = await signatures();
      await run("down");
      const down = await signatures();
      expect(down).toHaveLength(before.length);
      expect(down.some(r => r.definition.includes("_excluded_log_ids"))).toBe(false);
      for (const { name, params } of SQL_FUNCTION_CALLS) await callSqlFunction(database.pool, name, params);
      await run("up");
      expect(await signatures()).toEqual(before);
    });
  });

  describe("with about 20,000 logs", () => {
    beforeAll(async () => {
      // Two years of Alpha logs for the fixture's people, most of them in weeks nobody approved.
      await database.pool.query(
        `INSERT INTO task_work_log (task_id, user_id, time_spent, created_at)
         SELECT $1, (ARRAY[$2, $3, $4]::uuid[])[1 + n % 3], 60, NOW() - ((n % 730) || ' days')::interval
           FROM generate_series(1, 20000) AS n`,
        [IDS.billableTask, IDS.ann, IDS.bob, IDS.lead]);
      // Worst case: approvals have been on the whole time.
      await database.pool.query("UPDATE timesheet_settings SET approvals_enabled_at = NOW() - INTERVAL '3 years'");
      await database.pool.query("ANALYZE task_work_log");
    });

    it("finds the excluded ids and runs the functions, and logs how long that took", async () => {
      const timings: Record<string, number> = {};
      const timed = async <T>(label: string, work: () => Promise<T>): Promise<T> => {
        const start = process.hrtime.bigint();
        const result = await work();
        timings[label] = Math.round(Number(process.hrtime.bigint() - start) / 1e6);
        return result;
      };
      const approval = await resolveReportApproval({ user: sessionOf("owner") });
      const { excludedLogIds } = await timed("excluded ids", () => getProjectExclusions(approval, { projectId: IDS.alpha }));
      const ids = excludedLogIds as string[];
      for (const name of ["get_project_overview_data", "get_project_deadline_tasks", "get_tasks_by_project_member"]) {
        const { params } = SQL_FUNCTION_CALLS.find(f => f.name === name)!;
        await timed(`${name} unfiltered`, () => callSqlFunction(database.pool, name, params));
        await timed(`${name} filtered`, () => callSqlFunction(database.pool, name, [...params, ids]));
      }
      await timed("insights overview request", () => insights("insights overview"));

      process.stdout.write(`S13 timings, ${ids.length} excluded of ~20k logs (ms): ${JSON.stringify(timings)}\n`);
      expect(ids.length).toBeGreaterThan(5000);
    });
  });
});
