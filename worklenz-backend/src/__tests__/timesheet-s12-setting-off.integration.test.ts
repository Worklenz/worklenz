/**
 * S12: with "reports count approved time only" off, every report S12 filters runs the same SQL with
 * the same parameters and answers the same thing as before S12. The snapshots were recorded from the
 * code before the filter existed; they must not be updated to make a change pass.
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

import { createFullDatabase, FullDatabase } from "../tests/utils/full-database";
import { call, IDS, insertLog, seedReportData, stable } from "../tests/utils/report-harness";
import { reportCases, sessionOf } from "../tests/utils/report-cases";

const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;

/** The one query S12 adds while the setting is off: looking the setting up. */
const isSettingRead = (text: string) => /timesheet_settings/.test(text);

integration("timesheet S12 setting off (database)", () => {
  jest.setTimeout(180000);
  let database: FullDatabase;

  beforeAll(async () => {
    database = await createFullDatabase("ts_s12_off");
    mockPool = database.pool as any;
    await seedReportData(database.pool);
    await insertLog(database.pool, IDS.ann, IDS.billableTask, "2026-03-03T09:00:00Z", 6);
    await insertLog(database.pool, IDS.ann, IDS.internalTask, "2026-03-10T09:00:00Z", 2);
    await insertLog(database.pool, IDS.bob, IDS.betaTask, "2026-03-04T09:00:00Z", 4);
    await insertLog(database.pool, IDS.bob, IDS.billableTask, "2026-03-18T09:00:00Z", 3);
    await insertLog(database.pool, IDS.lead, IDS.betaTask, "2026-03-24T09:00:00Z", 1.5);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const cases = reportCases("2026-03-02", "2026-03-29");

  const run = async (name: string) => {
    const report = cases.find(c => c.name === name)!;
    mockStatements.length = 0;
    const session = sessionOf(report.as ?? "owner");
    const response = await call(report.handler, { user: session, ...report.req });
    return stable({
      queries: mockStatements.filter(statement => !isSettingRead(statement.text)),
      response: { status: response.status, body: response.body, disposition: response.headers["content-disposition"] },
    });
  };

  it.each(cases.map(c => c.name))("%s: no timesheet settings", async name => {
    expect(await run(name)).toMatchSnapshot();
  });

  describe("timesheets on, approved-only off", () => {
    beforeAll(async () => {
      await database.pool.query(
        `INSERT INTO timesheet_settings (organization_id, enabled, approvals_enabled_at, reports_approved_only)
         VALUES ($1, TRUE, '2026-03-02T00:00:00Z', FALSE)`, [IDS.org]);
    });

    it.each(cases.map(c => c.name))("%s", async name => {
      const result = await run(name) as { response: { status: number } };
      expect(result.response.status).toBe(200);
      expect(result).toMatchSnapshot();
    });
  });
});
