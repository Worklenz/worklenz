/**
 * S13: with "reports count approved time only" off, every finance and insights report runs the same
 * SQL with the same parameters and answers the same thing as before S13, and every SQL function that
 * gains a parameter answers the same when it is not passed. The snapshots were recorded from the
 * code before S13; they must not be updated to make a change pass.
 */
process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

let mockPool: { query: (...args: any[]) => any; connect: () => any } | undefined;
const mockStatements: Array<{ text: string; values: unknown[] }> = [];
jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: (text: string, values?: unknown[]) => {
      mockStatements.push({ text, values: values ?? [] });
      return mockPool!.query(text, values);
    },
    connect: () => mockPool!.connect(),
  },
}));
jest.mock("../shared/paddle-utils");

import { seedFinanceData, seedFinanceLogs } from "../tests/utils/finance-seed";
import { createFullDatabase, FullDatabase } from "../tests/utils/full-database";
import { call, IDS } from "../tests/utils/report-harness";
import { sessionOf } from "../tests/utils/report-cases";
import { callSqlFunction, s13ReportCases, SQL_FUNCTION_CALLS, steady } from "../tests/utils/s13-report-cases";

const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;

/** The one query the approved-time setting adds while it is off: looking the setting up. */
const isSettingRead = (text: string) => /timesheet_settings/.test(text);

integration("timesheet S13 setting off (database)", () => {
  jest.setTimeout(180000);
  let database: FullDatabase;

  beforeAll(async () => {
    database = await createFullDatabase("ts_s13_off");
    mockPool = database.pool as any;
    await seedFinanceData(database.pool);
    await seedFinanceLogs(database.pool);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const cases = s13ReportCases("2026-03-02", "2026-03-29");

  const run = async (name: string) => {
    const report = cases.find(c => c.name === name)!;
    mockStatements.length = 0;
    // Fresh objects each time: some handlers change the request they are given.
    const response = await call(report.handler, { user: sessionOf("owner"), ...JSON.parse(JSON.stringify(report.req)) });
    return {
      status: response.status,
      snapshot: steady({
        queries: mockStatements.filter(statement => !isSettingRead(statement.text)),
        response: { status: response.status, body: response.body, disposition: response.headers["content-disposition"] },
      }),
    };
  };

  it.each(cases.map(c => c.name))("%s: no timesheet settings", async name => {
    const { status, snapshot } = await run(name);
    expect(status).toBe(200);
    expect(snapshot).toMatchSnapshot();
  });

  it.each(SQL_FUNCTION_CALLS.map(f => f.name))("%s", async name => {
    const { params } = SQL_FUNCTION_CALLS.find(f => f.name === name)!;
    expect(steady(await callSqlFunction(database.pool, name, params))).toMatchSnapshot();
  });

  describe("timesheets on, approved-only off", () => {
    beforeAll(async () => {
      await database.pool.query(
        `INSERT INTO timesheet_settings (organization_id, enabled, approvals_enabled_at, reports_approved_only)
         VALUES ($1, TRUE, '2026-03-02T00:00:00Z', FALSE)`, [IDS.org]);
    });

    it.each(cases.map(c => c.name))("%s", async name => {
      const { status, snapshot } = await run(name);
      expect(status).toBe(200);
      expect(snapshot).toMatchSnapshot();
    });
  });
});
