import db from "../config/db";
import ReportingAllocationController from "../controllers/reporting/reporting-allocation-controller";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

describe("member timesheet capacity across teams", () => {
  // A day after the reported period, so all of its capacity has been completed.
  beforeAll(() => jest.useFakeTimers({ now: new Date("2026-12-03T00:00:00Z"), doNotFake: ["performance"] }));
  afterAll(() => jest.useRealTimers());

  const query = db.query as jest.Mock;
  const teamMembers = ["member-a", "member-b", "member-c", "member-d", "member-e", "member-f"];
  let includeOtherTeamMember = false;
  let isOtherTeamNonWorking = false;

  beforeEach(() => {
    includeOtherTeamMember = false;
    isOtherTeamNonWorking = false;
    query.mockReset();
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      // "Approved time only" is off: no setting row.
      if (sql.includes("timesheet_settings")) return { rows: [] };
      if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "Asia/Colombo" }] };
      if (sql.includes("FROM team_member_info_view tmiv")) {
        const rows = teamMembers.map(name => ({ team_member_id: name, team_id: "team-1", name, email: name, logged_time: "0", logged_to_date: "0" }));
        if (includeOtherTeamMember) rows.push({ team_member_id: "other-team-member", team_id: "team-2", name: "other-team-member", email: "team-2", logged_time: "3600", logged_to_date: "3600" });
        return { rows };
      }
      if (sql.includes("FROM organization_working_days")) {
        const weekends = params[0] === "team-2";
        const weekdays = !(weekends && isOtherTeamNonWorking);
        return { rows: [{ monday: weekdays, tuesday: weekdays, wednesday: weekdays, thursday: weekdays, friday: weekdays, saturday: weekends && weekdays, sunday: weekends && weekdays }] };
      }
      if (sql.includes("FROM teams t")) return { rows: [{ organization_id: params[0], team_name: params[0], hours_per_day: "8.00" }] };
      // Organization, country and state holidays are read together.
      if (sql.includes("FROM country_holidays")) return { rows: [{ date: "2026-11-08", is_recurring: false }, { date: "2026-11-24", is_recurring: false }] };
      if (sql.includes("FROM member_time_off")) return { rows: [
        { team_member_id: "member-a", start_date: "2026-11-17", end_date: "2026-11-18", is_full_day: true, hours_off: null },
        { team_member_id: "member-a", start_date: "2026-11-20", end_date: "2026-11-20", is_full_day: true, hours_off: null },
        { team_member_id: "member-b", start_date: "2026-11-05", end_date: "2026-11-05", is_full_day: false, hours_off: "4" },
        { team_member_id: "member-b", start_date: "2026-11-12", end_date: "2026-11-12", is_full_day: false, hours_off: "4" },
        { team_member_id: "member-c", start_date: "2026-11-24", end_date: "2026-11-24", is_full_day: true, hours_off: null },
      ] };
      return { rows: [] };
    });
  });

  const runReport = async (teams: string[]) => {
    const response = createMockResponse();
    await ReportingAllocationController.getMemberTimeSheets(createMockRequest({ body: {
      teams, projects: ["project"], categories: ["category"], members: [...teamMembers, "other-team-member"],
      date_range: ["2026-11-01", "2026-11-30"], billable: { billable: true, nonBillable: true },
    } }), response);
    return response.body.body;
  };

  it.each([["team-2", "team-1"], ["team-1", "team-2"]])(
    "uses the members' own weekday schedule regardless of selected team order (%s, %s)",
    async (...teams) => {
      const report = await runReport(teams);
      expect(report.totals.total_estimated_hours).toBe("928");
      expect(report.totals.capacity_breakdown).toEqual([{
        team_id: "team-1", team_name: "team-1", member_count: 6, working_days: 20,
        scheduled_working_days: 21, holiday_working_days: 1,
        hours_per_day: 8, capacity_before_time_off: 960, time_off_hours: 32, total_capacity: 928,
      }]);
      expect(report.filteredRows.map((row: { total_working_hours: number }) => row.total_working_hours)).toEqual([136, 152, 160, 160, 160, 160]);
    }
  );

  it("uses each team's schedule when members from both teams are selected", async () => {
    includeOtherTeamMember = true;
    const report = await runReport(["team-2", "team-1"]);
    expect(report.totals.total_estimated_hours).toBe("1152");
    expect(report.totals.capacity_breakdown).toEqual(expect.arrayContaining([
      expect.objectContaining({ team_id: "team-1", total_capacity: 928 }),
      expect.objectContaining({ team_id: "team-2", working_days: 28, total_capacity: 224 }),
    ]));
    expect(report.filteredRows.find((row: { name: string }) => row.name === "other-team-member").total_working_hours).toBe(224);
  });

  it("keeps working-team capacity when another team has no working days", async () => {
    includeOtherTeamMember = true;
    isOtherTeamNonWorking = true;
    const report = await runReport(["team-2", "team-1"]);
    expect(report.totals.total_estimated_hours).toBe("928");
    expect(report.totals.total_utilization).toBe("0.1");
    expect(report.filteredRows.find((row: { name: string }) => row.name === "other-team-member").total_working_hours).toBe(0);
  });
});
