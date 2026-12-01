import moment from "moment-timezone";
import db from "../config/db";
import ReportingAllocationController from "../controllers/reporting/reporting-allocation-controller";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));
jest.mock("../controllers/admin-center/utilization-settings-controller", () => ({
  getUtilizationThresholds: jest.fn().mockResolvedValue({}),
  classifyUtilization: jest.fn(),
}));

describe("member timesheet date boundaries", () => {
  const query = db.query as jest.Mock;

  beforeEach(() => {
    query.mockReset();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "Asia/Colombo" }] };
      if (sql.includes("SELECT t.organization_id")) return { rows: [{ organization_id: "org" }] };
      if (sql.includes("SELECT hours_per_day")) return { rows: [{ hours_per_day: 8 }] };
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
    expect(call[1]).toEqual(["team", start, end, "Asia/Colombo", "project", "category", "user-123", "member"]);

    const startInstant = moment.tz(start, "Asia/Colombo").toISOString();
    expect(startInstant).toBe("2026-10-31T18:30:00.000Z");
    expect(moment.utc("2026-10-31T20:47:00Z").isSameOrAfter(startInstant)).toBe(true);
  });
});
