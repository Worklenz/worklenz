/**
 * S12: "reports count approved time only". Every filtered report must add up to the approved weeks
 * (plus the time that needs no approval), and say how much is waiting.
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

import { createFullDatabase, FullDatabase } from "../tests/utils/full-database";
import { call, IDS } from "../tests/utils/report-harness";
import { ReportCase, reportCases, sessionOf } from "../tests/utils/report-cases";
import { HOURS, RANGE, seedApprovedOnly, weekAt } from "../tests/utils/approved-only-fixture";

const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;

integration("timesheet S12 approved-only reports (database)", () => {
  jest.setTimeout(180000);
  let database: FullDatabase;

  beforeAll(async () => {
    database = await createFullDatabase("ts_s12_on");
    mockPool = database.pool as any;
    await seedApprovedOnly(database.pool);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const cases = reportCases(RANGE.from, RANGE.to);
  const run = async (name: string, extra: { body?: object; query?: object; user?: object } = {}) => {
    const report = cases.find(c => c.name === name) as ReportCase;
    const response = await call(report.handler, {
      user: { ...sessionOf(report.as ?? "owner"), ...extra.user },
      body: { ...report.req.body, ...extra.body },
      query: { ...report.req.query, ...extra.query },
      params: report.req.params ?? {},
    });
    expect(response.status).toBe(200);
    return response as { status: number; headers: Record<string, string>; body: any };
  };

  describe("Time Logs", () => {
    it("totals are the approved weeks plus the time that needs no approval", async () => {
      const { body } = await run("time logs rows");
      expect(body.body.total_seconds).toBe(HOURS.counted * H);
      expect(body.approved_only).toEqual({ applied: true, can_show_all: true, pending_seconds: HOURS.pending * H });
      const sum = body.body.logs.reduce((total: number, log: any) => total + log.time_spent, 0);
      expect(sum).toBe(HOURS.counted * H);
    });

    it("leaves out both sides of the window edge, and shows only the inside as pending", async () => {
      const { body } = await run("time logs rows");
      const hours = body.body.logs.map((log: any) => log.time_spent / H).sort();
      expect(hours).toEqual([1, 1.5, 2, 5, 6, 8]);
      expect(body.approved_only.pending_seconds).toBe((2 + 0.5 + 4) * H);
    });

    it("counts an exempt member who already has an open week, and a guest", async () => {
      const { body } = await run("time logs grouped by member");
      const byName = Object.fromEntries(body.body.groups.map((g: any) => [g.group_label, g.subtotal / H]));
      expect(byName).toEqual({ "Ann Member": 13, "Bob Member": 6, "Gina Guest": 1.5, "Jo Joiner": 2, "Lee Lead": 1 });
      expect(body.approved_only.pending_seconds).toBe(HOURS.pending * H);
    });

    it("scopes the pending time to the report's own filters", async () => {
      const { body } = await run("time logs rows", { body: { user_ids: [IDS.bob] } });
      expect(body.body.total_seconds).toBe(6 * H);
      expect(body.approved_only.pending_seconds).toBe(4 * H);
    });

    it("counts only approved entries as changes", async () => {
      const { body } = await run("time logs changes");
      expect(body.body.changed_entries).toBe(6);
    });

    it("labels the exports in the file name and the first row", async () => {
      const csv = await run("time logs export csv");
      expect(csv.headers["content-disposition"]).toContain("Approved-time-only.csv");
      expect((csv.body as string).split("\n")[0]).toContain("Approved time only");
      for (const name of ["time logs export xlsx", "time logs grouped export xlsx"]) {
        const sheet = await run(name);
        expect(sheet.headers["content-disposition"]).toContain("Approved-time-only.xlsx");
        expect(sheet.body[1][0]).toBe('A1="Approved time only"');
        expect(sheet.body[2][0]).toMatch(/^A2="/);
      }
      const grouped = await run("time logs grouped export csv");
      expect((grouped.body as string).split("\n")[0]).toContain("Approved time only");
    });

    it("lets an Owner or Admin see all logged time, and nobody else", async () => {
      const all = await run("time logs rows", { body: { show_all_time: true } });
      expect(all.body.body.total_seconds).toBe(HOURS.all * H);
      expect(all.body.approved_only).toEqual({ applied: false, can_show_all: true, pending_seconds: 0 });
      const admin = await run("time logs rows", { body: { show_all_time: true }, user: { owner: false, is_admin: true } });
      expect(admin.body.body.total_seconds).toBe(HOURS.all * H);
      const other = await run("time logs rows", { body: { show_all_time: true }, user: { owner: false } });
      expect(other.body.body.total_seconds).toBe(HOURS.counted * H);
      expect(other.body.approved_only.can_show_all).toBe(false);
    });

    it("does not filter for a plan without approvals", async () => {
      const { body } = await run("time logs rows", { user: { plan_name: "Pro Plan" } });
      expect(body.body.total_seconds).toBe(HOURS.all * H);
      expect(body.approved_only).toBeUndefined();
    });
  });

  describe("reconciliation", () => {
    it("equals the sum of the approved weeks where every week needs approval", async () => {
      const { rows } = await database.pool.query(
        `SELECT SUM(twl.time_spent)::float8 AS seconds FROM timesheets ts
           JOIN task_work_log twl ON twl.user_id = ts.user_id
            AND twl.created_at >= ts.period_start AND twl.created_at < ts.period_end
          WHERE ts.status = 'approved' AND ts.user_id = ANY($1::uuid[])`, [[IDS.ann, IDS.bob]]);
      const { body } = await run("time logs rows", {
        body: { date_from: weekAt(-10), user_ids: [IDS.ann, IDS.bob] },
      });
      expect(rows[0].seconds).toBe(14 * H);
      expect(body.body.total_seconds).toBe(rows[0].seconds);
    });
  });

  describe("timesheet sheets and project reports", () => {
    const sum = (rows: any[], field: string) => rows.reduce((total, row) => total + Number(row[field]), 0);
    /** "23h 30m 0s", or "-" for none. */
    const seconds = (text: string) => {
      const [, h = "0", m = "0", s = "0"] = /(\d+)h (\d+)m (\d+)s/.exec(text) ?? [];
      return Number(h) * H + Number(m) * 60 + Number(s);
    };

    it("timesheet overview: members and projects add up to the counted time", async () => {
      const { body } = await run("timesheet overview");
      expect(body.body.users.reduce((t: number, u: any) => t + seconds(u.total_time), 0)).toBe(HOURS.counted * H);
      expect(body.body.projects.reduce((t: number, p: any) => t + seconds(p.total), 0)).toBe(HOURS.counted * H);
      expect(body.approved_only.pending_seconds).toBe(HOURS.pending * H);
    });

    it("timesheet overview export: labelled, with the counted totals", async () => {
      const file = await run("timesheet overview export");
      expect(file.headers["content-disposition"]).toContain("Approved time only");
      expect(file.body[1][0]).toBe('A1="Approved time only - Reporting Time Sheet"');
      expect(JSON.stringify(file.body)).toContain("23h 30m 0s");
      expect(JSON.stringify(file.body)).not.toContain("40h 0m 0s");
    });

    it.each(["projects time", "estimated vs actual"])("%s", async name => {
      const { body } = await run(name);
      expect(sum(body.body, "logged_time")).toBe(HOURS.counted * H);
      expect(body.approved_only.pending_seconds).toBe(HOURS.pending * H);
      expect(body.body[0]).not.toHaveProperty("pending_time");
      const all = await run(name, { body: { show_all_time: true } });
      expect(sum(all.body.body, "logged_time")).toBe(HOURS.all * H);
    });

    it("members time: totals, rows and changes", async () => {
      const members = [IDS.ownerMember, IDS.leadMember, IDS.annMember, IDS.bobMember,
        "00000000-0000-4000-8000-000000000024", "00000000-0000-4000-8000-000000000025"];
      const { body } = await run("members time with changes", { body: { members } });
      expect(body.body.totals.total_time_logs).toBe(HOURS.counted.toFixed(2));
      expect(sum(body.body.filteredRows, "logged_time")).toBe(HOURS.counted * H);
      expect(body.approved_only.pending_seconds).toBe(HOURS.pending * H);
      const all = await run("members time", { body: { members, show_all_time: true } });
      expect(all.body.body.totals.total_time_logs).toBe(HOURS.all.toFixed(2));
      // Without Gina and Jo selected their time is in neither number.
      const some = await run("members time");
      expect(some.body.body.totals.total_time_logs).toBe("20.00");
    });

    it("project drill-down and its export", async () => {
      const { body } = await run("project time logs");
      const logged = body.body.flatMap((day: any) => day.logs);
      expect(sum(logged, "time_spent")).toBe(21 * H);
      expect(body.approved_only.pending_seconds).toBe(2.5 * H);
      const file = await run("project time logs export");
      expect(file.headers["content-disposition"]).toContain("Approved time only");
      expect(file.body[1][0]).toBe('A1="Approved time only - Time Logs from Alpha"');
    });

    it("overview projects export: actual hours are the counted ones", async () => {
      const file = await run("overview projects export");
      const all = await run("overview projects export", { query: { show_all_time: "true" } });
      expect(file.body[1][0]).toBe('A1="Approved time only - Projects from Design"');
      expect(file.headers["content-disposition"]).toContain("Approved time only");
      expect(all.body[1][0]).toBe('A1="Projects from Design"');
      const actual = (sheet: any) => sheet.flat().filter((cell: string) => /^I\d+=/.test(cell)).slice(-2);
      expect(actual(file.body)).not.toEqual(actual(all.body));
    });
  });

  // The lead's reports are Ann, Bob, Gina and Jo: everything but the lead's own exempt hour.
  describe("Team Lead reports", () => {
    const hours = (rows: any[], field: string) => rows.reduce((t, row) => t + Number(row[field]), 0) / H;

    it("summary and performance count approved time, and never offer all time", async () => {
      const summary = await run("team lead summary", { query: { show_all_time: "true" } });
      expect(hours(summary.body.body.filteredRows, "total_time_minutes")).toBe(22.5);
      expect(summary.body.approved_only).toEqual({ applied: true, can_show_all: false, pending_seconds: HOURS.pending * H });
      expect(summary.body.body.filteredRows[0]).not.toHaveProperty("pending_time");

      const performance = await run("team lead performance");
      expect(hours(performance.body.body, "total_time_minutes")).toBe(22.5);
      expect(performance.body.approved_only.pending_seconds).toBe(HOURS.pending * H);
      expect(performance.body.body[0]).not.toHaveProperty("pending_time");
    });

    it("one member's logs", async () => {
      const { body } = await run("team lead member logs");
      expect(hours(body.body.logs, "time_spent")).toBe(13);
      expect(body.body.pagination.total).toBe(2);
      expect(body.approved_only.pending_seconds).toBe(2.5 * H);
    });
  });
});
