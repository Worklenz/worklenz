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
import { HOURS, RANGE, seedApprovedOnly } from "../tests/utils/approved-only-fixture";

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
});
