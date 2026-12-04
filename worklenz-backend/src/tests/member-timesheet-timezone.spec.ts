import moment from "moment-timezone";
import db from "../config/db";
import ReportingAllocationController from "../controllers/reporting/reporting-allocation-controller";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

describe("member timesheet date boundaries", () => {
  beforeAll(() => jest.useFakeTimers({ now: new Date("2026-12-03T00:00:00Z"), doNotFake: ["performance"] }));
  afterAll(() => jest.useRealTimers());

  const query = db.query as jest.Mock;

  beforeEach(() => {
    query.mockReset();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "Asia/Colombo" }] };
      return { rows: [] };
    });
  });

  it.each([
    ["2026-11-01", "2026-11-30"],
    ["2026-11-01", "2026-11-01"],
  ])("uses the viewer's local days for %s to %s", async (start, end) => {
    const req = createMockRequest({ body: {
      teams: ["team"], projects: ["project"], categories: ["category"], members: ["member"],
      date_range: [start, end], billable: { billable: true, nonBillable: true },
    } });
    await ReportingAllocationController.getMemberTimeSheets(req, createMockResponse());

    const call = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM team_member_info_view tmiv"));
    expect(call).toBeDefined();
    expect(call[0]).toContain("twl.created_at >= ($2::date)::timestamp AT TIME ZONE $4::text");
    expect(call[0]).toContain("twl.created_at < (($3::date + 1)::timestamp AT TIME ZONE $4::text)");
    // The last two are the day utilization is measured to and its timezone.
    expect(call[1]).toEqual(["team", start, end, "Asia/Colombo", "project", "category", "member", end, "Asia/Colombo"]);

    const startInstant = moment.tz(start, "Asia/Colombo").toISOString();
    expect(startInstant).toBe("2026-10-31T18:30:00.000Z");
    expect(moment.utc("2026-10-31T20:47:00Z").isSameOrAfter(startInstant)).toBe(true);
  });
});
