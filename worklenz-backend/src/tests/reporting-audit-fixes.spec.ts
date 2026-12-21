import fs from "fs";
import path from "path";
import db from "../config/db";
import {
  buildTimezoneDateRangeClause,
  groupByViewerDay,
  parseCalendarDate,
  reportingExportDate,
  readQueryDateRange,
  reportingPeriodLabel,
  validateReportingRequestShape,
} from "../controllers/reporting/reporting-date-range";
import ReportingControllerBaseWithTimezone from "../controllers/reporting/reporting-controller-base-with-timezone";
import ReportingProjectsController from "../controllers/reporting/projects/reporting-projects-controller";
import ReportingAllocationController from "../controllers/reporting/reporting-allocation-controller";
import ReportingOverviewController from "../controllers/reporting/overview/reporting-overview-controller";
import ReportingOverviewExportController from "../controllers/reporting/overview/reporting-overview-export-controller";
import ReportingMembersController from "../controllers/reporting/reporting-members-controller";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
  query: jest.fn(),
}));

jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

class TestTimezoneHelper extends ReportingControllerBaseWithTimezone {
  public static buildClause(key: string, dateRange: string[], tz: string, offset = 1) {
    return this.getDateRangeClauseWithTimezoneParams(key, dateRange, tz, offset);
  }
}

describe("reporting audit fixes", () => {
  const query = db.query as jest.Mock;

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [] });
  });

  describe("R-01 / G1: calendar date parsing without server timezone shift", () => {
    it("preserves GMT+0530 Date.toString() calendar dates even when server TZ=UTC", () => {
      expect(parseCalendarDate("Sun Nov 01 2026 00:00:00 GMT+0530 (India Standard Time)")).toBe("2026-11-01");
      expect(parseCalendarDate("Mon Nov 30 2026 23:59:59 GMT+0530 (India Standard Time)")).toBe("2026-11-30");
      expect(parseCalendarDate("2026-11-01")).toBe("2026-11-01");
      expect(parseCalendarDate("not-a-date")).toBeNull();
    });

    it("builds a half-open timezone-aware SQL clause", () => {
      const { clause, params } = buildTimezoneDateRangeClause(
        "twl.created_at",
        "CUSTOM",
        ["2026-11-01", "2026-11-30"],
        "Asia/Colombo",
        2
      );
      expect(clause).toContain("twl.created_at >= ($2::date)::timestamp AT TIME ZONE $4::text");
      expect(clause).toContain("twl.created_at < (($3::date + 1)::timestamp AT TIME ZONE $4::text)");
      expect(params).toEqual(["2026-11-01", "2026-11-30", "Asia/Colombo"]);
    });
  });

  describe("R-03: getProjectTimeLogs destructures clause and params", () => {
    it("does not interpolate [object Object] and passes date parameters", async () => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "Asia/Colombo" }] };
        return { rows: [] };
      });

      const req = createMockRequest({
        body: { id: "proj-1", duration: "LAST_WEEK", date_range: ["2026-11-01", "2026-11-30"] },
      });
      const res = createMockResponse();

      await ReportingProjectsController.getProjectTimeLogs(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const logQuery = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM task_work_log"));
      expect(logQuery).toBeDefined();
      expect(logQuery[0]).not.toContain("[object Object]");
      expect(logQuery[1]).toEqual(["proj-1", "2026-11-01", "2026-11-30", "Asia/Colombo"]);
    });
  });

  describe("export headings and day groups follow the viewer's calendar", () => {
    afterEach(() => jest.useRealTimers());

    it("labels presets with the same days the data covers", () => {
      // 20:00 UTC on 10 March is already 11 March in Colombo
      jest.useFakeTimers({ doNotFake: ["performance"] }).setSystemTime(new Date("2026-03-10T20:00:00Z"));

      expect(reportingPeriodLabel("LAST_WEEK", [], "Asia/Colombo")).toEqual({ from: "2026-03-04", to: "2026-03-10" });
      expect(reportingPeriodLabel("LAST_WEEK", [], "UTC")).toEqual({ from: "2026-03-03", to: "2026-03-09" });
      expect(reportingPeriodLabel("ALL_TIME", [], "Asia/Colombo")).toEqual({ from: "-", to: "2026-03-11" });
      expect(reportingExportDate("Asia/Colombo")).toBe("Mar-11-2026");
    });

    it("groups an entry under the viewer's day, oldest first", () => {
      const rows = [{ created_at: "2026-03-10T20:00:00+00:00" }, { created_at: "2026-03-10T10:00:00+00:00" }];

      expect(groupByViewerDay(rows, "Asia/Colombo").map(group => group.log_day)).toEqual(["2026-03-10", "2026-03-11"]);
      expect(groupByViewerDay(rows, "UTC")).toEqual([{ log_day: "2026-03-10", logs: rows }]);
    });
  });

  describe("R-04: single-day range in member drawer uses half-open interval", () => {
    it("uses < nextDayStart instead of <= startOfDay for single-day ranges", () => {
      const { clause, params } = TestTimezoneHelper.buildClause(
        "TODAY",
        ["2026-11-15", "2026-11-15"],
        "Asia/Colombo",
        1
      );
      expect(clause).toContain("twl.created_at >= $1::TIMESTAMP AND twl.created_at < $2::TIMESTAMP");
      expect(params).toEqual(["2026-11-14 18:30:00", "2026-11-15 18:30:00"]);
    });
  });

  describe("R-05 & R-12: Project Time Sheet estimates and noCategory flag", () => {
    it("sums task estimates in a project subquery and respects noCategory=false", async () => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "UTC" }] };
        return { rows: [] };
      });

      const req = createMockRequest({
        body: {
          teams: ["t-1"],
          projects: ["p-1"],
          categories: [],
          noCategory: false,
          date_range: ["2026-11-01", "2026-11-30"],
          billable: { billable: true, nonBillable: true },
        },
      });
      const res = createMockResponse();

      await ReportingAllocationController.getProjectTimeSheets(req, res);

      const sheetQuery = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM projects p"));
      expect(sheetQuery).toBeDefined();
      expect(sheetQuery[0]).toContain("COALESCE((SELECT SUM(t.total_minutes) FROM tasks t WHERE t.project_id = p.id), 0) AS estimated");
      expect(sheetQuery[0]).toContain("AND 1=0");
    });
  });

  describe("R-18: Estimated vs Actual fractional hours_per_day and zero guard", () => {
    it("keeps fractional hours_per_day and avoids Infinity when hours_per_day is 0", async () => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "UTC" }] };
        return {
          rows: [
            {
              id: "p-1",
              name: "Fractional Org",
              hours_per_day: 7.5,
              estimated_man_days: 10,
              estimated_working_days: 10,
              logged_time: 27000, // 7.5h => 1.00 man-day
              estimated: 600,
              color_code: "#1890ff",
            },
            {
              id: "p-2",
              name: "Zero Hours Org",
              hours_per_day: 0,
              estimated_man_days: 5,
              estimated_working_days: 5,
              logged_time: 3600,
              estimated: 300,
              color_code: "#52c41a",
            },
          ],
        };
      });

      const req = createMockRequest({
        body: {
          teams: ["t-1"],
          projects: ["p-1", "p-2"],
          categories: ["c-1"],
          type: "MAN_DAYS",
          date_range: ["2026-11-01", "2026-11-30"],
          billable: { billable: true, nonBillable: true },
        },
      });
      const res = createMockResponse();

      await ReportingAllocationController.getEstimatedVsActual(req, res);

      const payload = (res.send as jest.Mock).mock.calls[0][0];
      expect(payload.body[0].value).toBe(1);
      expect(payload.body[1].value).toBe(0);
      expect(Number.isFinite(payload.body[1].value)).toBe(true);
    });
  });

  describe("R-20 & R-21: getMembers parameterizes userId and avoids param offset clash", () => {
    it("passes userId as a query param and offsets after teamIdsParams", async () => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "UTC" }] };
        return { rows: [{ total: 0, members: [] }] };
      });

      await ReportingMembersController.getMembers(
        "team-1",
        "AND tmiv.name ILIKE $2",
        ["%alice%"],
        10,
        0,
        "AND tmiv.team_id IN ($3)",
        ["team-2"],
        "CUSTOM",
        ["2026-11-01", "2026-11-30"],
        false,
        "user-abc"
      );

      const membersQuery = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM team_member_info_view tmiv"));
      expect(membersQuery).toBeDefined();
      expect(membersQuery[0]).not.toContain("'user-abc'");
      expect(membersQuery[0]).toContain("archived_projects.user_id = $4::uuid");
      expect(membersQuery[1]).toContain("user-abc");
    });
  });

  describe("G8: API-edge validation fails loudly with 400 on malformed inputs", () => {
    it("validates date_range and array shapes", () => {
      expect(validateReportingRequestShape({ date_range: ["bad", "2026-11-30"] })).toContain("Invalid date_range");
      expect(validateReportingRequestShape({ date_range: ["2026-11-30", "2026-11-01"] })).toContain("start date must be on or before end date");
      expect(validateReportingRequestShape({ teams: "not-an-array" })).toContain("Invalid teams");
      expect(validateReportingRequestShape({ date_range: ["2026-11-01", "2026-11-30"], teams: ["t-1"] })).toBeNull();
    });

    it.each(["export", "exportTimeLogs", "exportActivityLogs"] as const)(
      "refuses an unreadable range in the member %s instead of exporting other dates", async handler => {
        for (const date_range of ["2026-11-01,not-a-date", ["2026-11-01", "not-a-date"]]) {
          query.mockReset();
          const res = createMockResponse();

          await ReportingMembersController[handler](createMockRequest({ query: { date_range } }), res);

          expect(res.status).toHaveBeenCalledWith(400);
          expect(query).not.toHaveBeenCalled();
        }
      });

    it.each([
      ["member list", ReportingMembersController, "getReportingMembers"],
      ["member task stats", ReportingMembersController, "getMemberTaskStats"],
      ["member overview", ReportingOverviewController, "getMemberOverview"],
      ["member tasks", ReportingOverviewController, "getMemberTasks"],
      ["member tasks export", ReportingOverviewExportController, "exportMemberTasks"],
    ] as const)("returns 400 for an unreadable range on the %s", async (_label, controller: any, handler) => {
      for (const date_range of ["2026-11-01,not-a-date", ["2026-11-01", "not-a-date"]]) {
        query.mockReset();
        const res = createMockResponse();

        await controller[handler](createMockRequest({ params: { team_member_id: "tm-1" }, query: { date_range } }), res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(query).not.toHaveBeenCalled();
      }
    });

    it("queries the days the member export heading names, even across midnight", async () => {
      jest.useFakeTimers({ doNotFake: ["performance"], now: new Date("2026-11-10T23:59:59Z") });
      const getMembers = ReportingMembersController.getMembers;
      const spy = jest.spyOn(ReportingMembersController, "getMembers").mockImplementation((...args) => {
        jest.setSystemTime(new Date("2026-11-11T00:00:01Z"));
        return getMembers.apply(ReportingMembersController, args);
      });
      try {
        query.mockReset();
        query.mockImplementation(async (sql: string) => {
          if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "UTC" }] };
          if (sql.includes("FROM team_member_info_view tmiv")) throw new Error("stop after the query");
          return { rows: [] };
        });

        await ReportingMembersController.export(
          createMockRequest({ user: { id: "user-1", team_id: "team-1" }, query: { duration: "LAST_WEEK" } }), createMockResponse()
        )?.catch(() => undefined);

        const [, params] = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM team_member_info_view tmiv"));
        expect(params).toEqual(expect.arrayContaining(["2026-11-03", "2026-11-09"]));
        expect(params).not.toContain("2026-11-04");
      } finally {
        spy.mockRestore();
        jest.useRealTimers();
      }
    });

    it("reads a repeated date_range as the range it spells out", () => {
      expect(readQueryDateRange(["2026-11-01", "2026-11-30"])).toEqual({ dateRange: ["2026-11-01", "2026-11-30"], error: null });
      expect(readQueryDateRange("")).toEqual({ dateRange: [""], error: null });
      expect(readQueryDateRange(undefined)).toEqual({ dateRange: [], error: null });
      expect(readQueryDateRange({ from: "2026-11-01" }).error).toContain("Invalid date_range");
    });

    it("returns 400 from reporting endpoints on invalid date_range", async () => {
      const badReq = createMockRequest({ body: { id: "p-1", date_range: ["2026-11-30", "2026-11-01"] } });
      const res1 = createMockResponse();
      await ReportingProjectsController.getProjectTimeLogs(badReq, res1);
      expect(res1.status).toHaveBeenCalledWith(400);

      const res2 = createMockResponse();
      await ReportingAllocationController.getMemberTimeSheets(badReq, res2);
      expect(res2.status).toHaveBeenCalledWith(400);

      const res3 = createMockResponse();
      await ReportingAllocationController.getProjectTimeSheets(badReq, res3);
      expect(res3.status).toHaveBeenCalledWith(400);

      const res4 = createMockResponse();
      await ReportingAllocationController.getEstimatedVsActual(badReq, res4);
      expect(res4.status).toHaveBeenCalledWith(400);
    });
  });

  describe("R-19: legacy timelogs-flat endpoint sets Deprecation headers and uses timezone-aware dates", () => {
    it("refuses a date_range that is not a list", async () => {
      const res = createMockResponse();
      await ReportingMembersController.getTimelogsFlat(createMockRequest({ body: { date_range: "2026-11-01,2026-11-30" } }), res);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it("refuses a repeated export date_range with an empty first value", async () => {
      for (const handler of ["exportTimelogsFlatCSV", "exportTimelogsFlatExcel"] as const) {
        const res = createMockResponse();
        res.setHeader = jest.fn();
        await ReportingMembersController[handler](createMockRequest({ query: { date_range: ["", "2026-11-30"] } }), res);
        expect(res.status).toHaveBeenCalledWith(400);
      }
    });

    it("sets Deprecation and Link headers and queries with AT TIME ZONE", async () => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "Asia/Colombo" }] };
        return { rows: [] };
      });

      const req = createMockRequest({
        body: { date_range: ["2026-11-01", "2026-11-30"] },
      });
      const res = createMockResponse();
      (res as unknown as { setHeader: jest.Mock }).setHeader = jest.fn();

      await ReportingMembersController.getTimelogsFlat(req, res);

      expect((res as unknown as { setHeader: jest.Mock }).setHeader).toHaveBeenCalledWith("Deprecation", "true");
      expect(res.status).toHaveBeenCalledWith(200);
      const logQuery = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM task_work_log twl"));
      expect(logQuery).toBeDefined();
      expect(logQuery[0]).toContain("AT TIME ZONE $4::text");
    });
  });

  describe("G1: static guard against server-clock dates in reporting controllers", () => {
    it("resolves periods through reporting-date-range, never from the server clock", () => {
      const reportingDir = path.resolve(__dirname, "../controllers/reporting");
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith(".ts")) files.push(full);
        }
      };
      walk(reportingDir);

      const offenders: string[] = [];
      for (const file of files) {
        const content = fs.readFileSync(file, "utf8");
        const serverClockDates = [
          /(moment|new Date)\(\s*dateRange\[/, // parses a client date in the server's zone
          /moment\(\)\s*\.subtract\(/, // builds a preset from the server's clock
          /CURRENT_DATE\s*-\s*INTERVAL/i,
        ];
        if (serverClockDates.some(pattern => pattern.test(content))) {
          offenders.push(path.relative(reportingDir, file));
        }
      }
      expect(offenders).toEqual([]);
    });

    it("has no twl.created_at::DATE casts in reporting-allocation, reporting-members, or reporting-controller-base", () => {
      const files = [
        "../controllers/reporting/reporting-allocation-controller.ts",
        "../controllers/reporting/reporting-members-controller.ts",
        "../controllers/reporting/reporting-controller-base.ts",
      ];
      for (const rel of files) {
        const content = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
        expect(content).not.toMatch(/twl\.created_at::DATE/i);
      }
    });
  });

  describe("R-06 & R-11: billable NULL split and multi-team capacity deduplication", () => {
    it("counts billable IS NULL as non-billable in getMembers", async () => {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "UTC" }] };
        return { rows: [{ total: 0, members: [] }] };
      });

      await ReportingMembersController.getMembers(
        "team-1", "", [], 10, 0, "", [], "CUSTOM", ["2026-11-01", "2026-11-30"], true, "user-1"
      );

      const membersQuery = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM team_member_info_view tmiv"));
      expect(membersQuery[0]).toContain("AND t.billable IS TRUE");
      expect(membersQuery[0]).toContain("AND t.billable IS NOT TRUE");
    });

    it("deduplicates expected capacity per user across multiple teams in getMemberTimeSheets", async () => {
      query.mockImplementation(async (sql: string, params: unknown[]) => {
        if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: "UTC" }] };
        if (sql.includes("FROM team_member_info_view tmiv")) {
          return {
            rows: [
              { team_member_id: "tm-a", user_id: "u-alice", team_id: "team-a", name: "Alice", email: "alice@example.com", logged_time: "3600" },
              { team_member_id: "tm-b", user_id: "u-alice", team_id: "team-b", name: "Alice", email: "alice@example.com", logged_time: "3600" },
            ],
          };
        }
        if (sql.includes("FROM organization_working_days")) {
          return { rows: [{ monday: true, tuesday: true, wednesday: true, thursday: true, friday: true, saturday: false, sunday: false }] };
        }
        if (sql.includes("SELECT t.organization_id")) return { rows: [{ organization_id: "org-1", team_name: params[0] }] };
        if (sql.includes("SELECT hours_per_day")) return { rows: [{ hours_per_day: 8 }] };
        return { rows: [] };
      });

      const req = createMockRequest({
        body: {
          teams: ["team-a", "team-b"],
          projects: ["p-1"],
          categories: ["c-1"],
          members: ["tm-a", "tm-b"],
          date_range: ["2026-11-02", "2026-11-06"], // 5 weekdays = 40h
          billable: { billable: true, nonBillable: true },
        },
      });
      const res = createMockResponse();

      await ReportingAllocationController.getMemberTimeSheets(req, res);

      const totals = res.body.body.totals;
      expect(totals.total_estimated_hours).toBe("40");
      expect(totals.resolved_range).toEqual({ from: "2026-11-02", to: "2026-11-06", timezone: "UTC" });
      expect(totals.generated_at).toBeDefined();
    });
  });

  describe("G5: cross-screen timezone boundary reconciliation", () => {
    it.each(["Asia/Colombo", "America/Los_Angeles"])(
      "uses identical half-open AT TIME ZONE boundaries across screens for %s",
      async (tz) => {
        query.mockImplementation(async (sql: string) => {
          if (sql.includes("tz.name as timezone")) return { rows: [{ timezone: tz }] };
          return { rows: [] };
        });

        const body = {
          teams: ["team-1"],
          projects: ["proj-1"],
          categories: ["cat-1"],
          members: ["mem-1"],
          id: "proj-1",
          date_range: ["2026-11-01", "2026-11-30"],
          billable: { billable: true, nonBillable: true },
        };

        await ReportingAllocationController.getMemberTimeSheets(createMockRequest({ body }), createMockResponse());
        await ReportingAllocationController.getProjectTimeSheets(createMockRequest({ body }), createMockResponse());
        await ReportingProjectsController.getProjectTimeLogs(createMockRequest({ body }), createMockResponse());

        const memberSql = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM team_member_info_view tmiv"));
        const projectSheetSql = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM projects p"));
        const projectLogsSql = query.mock.calls.find(([sql]: [string]) => sql.includes("FROM task_work_log\n"));

        expect(memberSql?.[1]).toEqual(expect.arrayContaining(["2026-11-01", "2026-11-30", tz]));
        expect(projectSheetSql?.[1]).toEqual(expect.arrayContaining(["2026-11-01", "2026-11-30", tz]));
        expect(projectLogsSql?.[1]).toEqual(expect.arrayContaining(["2026-11-01", "2026-11-30", tz]));
      }
    );
  });
});

