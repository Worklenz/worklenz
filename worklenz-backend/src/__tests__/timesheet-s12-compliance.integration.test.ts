/** S12: the compliance counts against a fixture whose answers are worked out by hand. */
let mockPool: { query: (...args: any[]) => any; connect: () => any } | undefined;
jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: (...args: any[]) => mockPool!.query(...args),
    connect: () => mockPool!.connect(),
  },
}));
jest.mock("../shared/paddle-utils");

import { buildComplianceCsv, getComplianceReport } from "../services/timesheets/compliance.service";
import { addDays } from "../shared/task-hours";
import { snapToWeekStart } from "../shared/timesheet-week";
import { createFullDatabase, FullDatabase } from "../tests/utils/full-database";
import { IDS, seedReportData } from "../tests/utils/report-harness";

const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;
const OPS = "00000000-0000-4000-8000-000000000003";
const CAT = "00000000-0000-4000-8000-000000000016";
const GINA = "00000000-0000-4000-8000-000000000014";

const thisWeek = snapToWeekStart(new Date().toISOString().slice(0, 10), 1);
const weekAt = (offset: number) => addDays(thisWeek, offset * 7);

integration("timesheet S12 compliance (database)", () => {
  jest.setTimeout(180000);
  let database: FullDatabase;

  const session = (who: string) => ({ id: who, organization_id: IDS.org, team_id: IDS.team }) as any;

  /** A saved week with its history. `day` counts from the week's Monday; 4 is Friday, 8 next Tuesday. */
  const week = async (userId: string, offset: number, status: string, events: Array<[string, number, number?]>) => {
    const { rows } = await database.pool.query(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status)
       VALUES ($1, $2, $3::date, 'UTC', $4, $5, $6) RETURNING id`,
      [userId, IDS.org, weekAt(offset), `${weekAt(offset)}T00:00:00Z`, `${weekAt(offset + 1)}T00:00:00Z`, status]);
    for (const [action, day, hour = 0] of events) {
      await database.pool.query(
        "INSERT INTO timesheet_events (timesheet_id, action, created_at) VALUES ($1, $2, $3::timestamptz + make_interval(hours => $4))",
        [rows[0].id, action, `${addDays(weekAt(offset), day)}T00:00:00Z`, hour]);
    }
  };

  beforeAll(async () => {
    database = await createFullDatabase("ts_s12_cmp");
    mockPool = database.pool as any;
    const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
    await seedReportData(database.pool);
    await q("INSERT INTO teams (id, name, user_id, organization_id) VALUES ($1, 'Ops', $2, $3)", [OPS, IDS.owner, IDS.org]);
    const role = (await q("INSERT INTO roles (name, team_id) VALUES ('Member', $1) RETURNING id", [OPS])).rows[0].id;
    for (const [id, name] of [[CAT, "Cat Member"], [GINA, "Gina Guest"]]) {
      await q("INSERT INTO users (id, name, email, timezone_id) VALUES ($1, $2, $3, (SELECT id FROM timezones WHERE name = 'UTC'))",
        [id, name, `${name.split(" ")[0].toLowerCase()}@example.test`]);
    }
    for (const [userId, teamId, roleId, guest] of [[CAT, OPS, role, false], [IDS.ann, OPS, role, false], [GINA, IDS.team, IDS.memberRole, true]]) {
      await q("INSERT INTO team_members (user_id, team_id, role_id, is_guest, created_at) VALUES ($1, $2, $3, $4, '2025-01-01T00:00:00Z')",
        [userId, teamId, roleId, guest]);
    }
    await q("INSERT INTO timesheet_settings (organization_id, enabled, approvals_enabled_at) VALUES ($1, TRUE, $2)",
      [IDS.org, `${weekAt(-10)}T00:00:00Z`]);
    for (const userId of [IDS.owner, IDS.lead]) {
      await q("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [IDS.org, userId]);
    }

    // Ann: on time and approved after 10h; late and rejected after 4h; missing; this week sent early.
    await week(IDS.ann, -3, "approved", [["submitted", 4], ["approved", 4, 10]]);
    await week(IDS.ann, -2, "rejected", [["submitted", 8], ["rejected", 8, 4]]);
    await week(IDS.ann, 0, "submitted", [["submitted", 0]]);
    // Bob: rejected then approved 2h after sending it again; recalled, so missing; auto-approved.
    await week(IDS.bob, -3, "approved", [["submitted", 4], ["rejected", 4, 30], ["resubmitted", 9], ["approved", 9, 2]]);
    await week(IDS.bob, -2, "open", [["submitted", 4], ["recalled", 4, 1]]);
    await week(IDS.bob, -1, "approved", [["submitted", 4], ["auto_approved", 4]]);
    // Cat: only last week, still waiting.
    await week(CAT, -1, "submitted", [["submitted", 4]]);
  });
  afterAll(async () => {
    await database?.drop();
  });

  const range = { from: weekAt(-3), to: weekAt(0) };
  const counts = (members: number, due: number, onTime: number, late: number, missing: number, approved: number, rejected: number, lag: number | null) =>
    ({ members, due, onTime, late, missing, approved, rejected, approvalLagSeconds: lag });

  it("counts each team, and each person once in the total", async () => {
    const report = await getComplianceReport(session(IDS.owner), range);
    expect(report.scope).toBe("organization");
    expect(report.teams).toEqual([
      { teamId: IDS.team, name: "Design", ...counts(2, 7, 4, 1, 2, 3, 1, (16 * H) / 3) },
      { teamId: OPS, name: "Ops", ...counts(2, 7, 3, 1, 3, 1, 1, 7 * H) },
    ]);
    expect(report.total).toEqual(counts(3, 10, 5, 1, 4, 3, 1, (16 * H) / 3));
  });

  it("shows a Team Lead their reports only", async () => {
    const report = await getComplianceReport(session(IDS.lead), range);
    expect(report.scope).toBe("reports");
    expect(report.teams.map(t => t.name)).toEqual(["Design"]);
    expect(report.total).toEqual(counts(2, 7, 4, 1, 2, 3, 1, (16 * H) / 3));
  });

  it("refuses everyone else, and a range it cannot answer", async () => {
    await expect(getComplianceReport(session(IDS.ann), range)).rejects.toMatchObject({ status: 403 });
    for (const bad of [{ from: "soon" }, { from: weekAt(0), to: weekAt(-2) }, { to: weekAt(1) }, { from: weekAt(-60) }]) {
      await expect(getComplianceReport(session(IDS.owner), bad)).rejects.toMatchObject({ status: 400 });
    }
  });

  it("leaves out weeks before approvals were enabled", async () => {
    const report = await getComplianceReport(session(IDS.owner), { from: weekAt(-14), to: weekAt(-11) });
    expect(report.total).toEqual(counts(0, 0, 0, 0, 0, 0, 0, null));
  });

  it("exports the same numbers as CSV", async () => {
    const lines = buildComplianceCsv(await getComplianceReport(session(IDS.owner), range)).split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('"Team","Members","Weeks due"');
    expect(lines[1]).toBe('"Design","2","7","4","1","2","3","1","5.3"');
    expect(lines[3]).toBe('"Total","3","10","5","1","4","3","1","5.3"');
  });
});
