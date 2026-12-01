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
  classifyUtilization: jest.fn().mockReturnValue("optimal"),
}));

describe("member timesheet capacity across teams", () => {
  const query = db.query as jest.Mock;
  const teamMembers = ["gayan", "malinga", "nuwan", "sasith", "shamika", "supun"];
  let includeFinanceMember = false;
  let isFinanceNonWorking = false;

  beforeEach(() => {
    includeFinanceMember = false;
    isFinanceNonWorking = false;
    query.mockReset();
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "Asia/Colombo" }] };
      if (sql.includes("FROM team_member_info_view tmiv")) {
        const rows = teamMembers.map(name => ({ team_member_id: name, team_id: "ncinga", name, email: name, logged_time: "0" }));
        if (includeFinanceMember) rows.push({ team_member_id: "finance-member", team_id: "finance", name: "finance-member", email: "finance", logged_time: "3600" });
        return { rows };
      }
      if (sql.includes("FROM organization_working_days")) {
        const weekends = params[0] === "finance";
        const weekdays = !(weekends && isFinanceNonWorking);
        return { rows: [{ monday: weekdays, tuesday: weekdays, wednesday: weekdays, thursday: weekdays, friday: weekdays, saturday: weekends && weekdays, sunday: weekends && weekdays }] };
      }
      if (sql.includes("SELECT t.organization_id")) return { rows: [{ organization_id: params[0], team_name: params[0] }] };
      if (sql.includes("FROM organization_holiday_settings")) return { rows: [{ country_code: "LK", auto_sync_holidays: true }] };
      if (sql.includes("FROM country_holidays")) return { rows: [{ date: "2026-11-08", is_recurring: false }, { date: "2026-11-24", is_recurring: false }] };
      if (sql.includes("SELECT hours_per_day")) return { rows: [{ hours_per_day: "8.00" }] };
      if (sql.includes("FROM member_time_off")) return { rows: [
        { team_member_id: "malinga", start_date: "2026-11-10", end_date: "2026-11-11", is_full_day: true, hours_off: null },
        { team_member_id: "malinga", start_date: "2026-11-27", end_date: "2026-11-27", is_full_day: true, hours_off: null },
        { team_member_id: "supun", start_date: "2026-11-04", end_date: "2026-11-04", is_full_day: false, hours_off: "4" },
        { team_member_id: "supun", start_date: "2026-11-11", end_date: "2026-11-11", is_full_day: false, hours_off: "4" },
        { team_member_id: "sasith", start_date: "2026-11-24", end_date: "2026-11-24", is_full_day: true, hours_off: null },
      ] };
      return { rows: [] };
    });
  });

  const runReport = async (teams: string[]) => {
    const response = createMockResponse();
    await ReportingAllocationController.getMemberTimeSheets(createMockRequest({ body: {
      teams, projects: ["project"], categories: ["category"], members: [...teamMembers, "finance-member"],
      date_range: ["2026-11-01", "2026-11-30"], billable: { billable: true, nonBillable: true },
    } }), response);
    return response.body.body;
  };

  it.each([["finance", "ncinga"], ["ncinga", "finance"]])(
    "uses the members' own weekday schedule regardless of selected team order (%s, %s)",
    async (...teams) => {
      const report = await runReport(teams);
      expect(report.totals.total_estimated_hours).toBe("928");
      expect(report.totals.capacity_breakdown).toEqual([{
        team_id: "ncinga", team_name: "ncinga", member_count: 6, working_days: 20,
        scheduled_working_days: 21, holiday_working_days: 1,
        hours_per_day: 8, capacity_before_time_off: 960, time_off_hours: 32, total_capacity: 928,
      }]);
      expect(report.filteredRows.map((row: { total_working_hours: number }) => row.total_working_hours)).toEqual([160, 136, 160, 160, 160, 152]);
    }
  );

  it("uses each team's schedule when members from both teams are selected", async () => {
    includeFinanceMember = true;
    const report = await runReport(["finance", "ncinga"]);
    expect(report.totals.total_estimated_hours).toBe("1152");
    expect(report.totals.capacity_breakdown).toEqual(expect.arrayContaining([
      expect.objectContaining({ team_id: "ncinga", total_capacity: 928 }),
      expect.objectContaining({ team_id: "finance", working_days: 28, total_capacity: 224 }),
    ]));
    expect(report.filteredRows.find((row: { name: string }) => row.name === "finance-member").total_working_hours).toBe(224);
  });

  it("keeps working-team capacity when another team has no working days", async () => {
    includeFinanceMember = true;
    isFinanceNonWorking = true;
    const report = await runReport(["finance", "ncinga"]);
    expect(report.totals.total_estimated_hours).toBe("928");
    expect(report.totals.total_utilization).toBe("0.1");
    expect(report.filteredRows.find((row: { name: string }) => row.name === "finance-member").total_working_hours).toBe(0);
  });
});
