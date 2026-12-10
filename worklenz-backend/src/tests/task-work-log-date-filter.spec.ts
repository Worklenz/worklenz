jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
  },
}));

jest.mock("../shared/io", () => ({
  __esModule: true,
  IO: {
    in: jest.fn().mockReturnThis(),
    emit: jest.fn(),
  },
}));

jest.mock("../shared/time-entries-visibility", () => ({
  resolveTimeEntriesVisibilityScope: jest.fn().mockResolvedValue({ canViewAll: true, projectIds: [] }),
  buildTimeEntriesScopePredicate: jest.fn().mockImplementation((_scope, _userParamIdx, _projectExpr, _visibility, params) => ({
    clause: "TRUE",
    nextParamIdx: params.length + 1,
  })),
}));

import db from "../config/db";
import TaskWorklogController, { buildUserTimezoneDateCondition } from "../controllers/task-work-log-controller";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;

describe("buildUserTimezoneDateCondition", () => {
  it("builds user-timezone-aware timestamptz bounds for today, yesterday, last_week, and this_week", () => {
    for (const filter of ["today", "yesterday", "last_week", "this_week"]) {
      const params: unknown[] = ["user-1", "team-1"];
      const res = buildUserTimezoneDateCondition(filter, 1, params, 3);

      expect(res.nextParamIdx).toBe(3);
      expect(res.condition).toContain("twl.created_at >=");
      expect(res.condition).toContain("twl.created_at <");
      expect(res.condition).toContain("users u_tz LEFT JOIN timezones tz ON tz.id = u_tz.timezone_id WHERE u_tz.id = $1");
      expect(res.condition).not.toContain("CURRENT_DATE");
    }
  });

  it("shifts custom date_from and date_to boundaries by the user timezone offset", () => {
    const params: unknown[] = ["user-1", "team-1"];
    const res = buildUserTimezoneDateCondition("custom", 1, params, 3, "2026-10-28", "2026-10-29");

    expect(res.nextParamIdx).toBe(5);
    expect(params).toEqual(["user-1", "team-1", "2026-10-28", "2026-10-29"]);
    expect(res.condition).toContain("$3::date::timestamp");
    expect(res.condition).toContain("($4::date + INTERVAL '1 day')::timestamp");
    expect(res.condition).toContain("AT TIME ZONE 'UTC'");
  });

  it("returns empty condition for unrecognized filters", () => {
    const params: unknown[] = ["user-1"];
    const res = buildUserTimezoneDateCondition("all_time", 1, params, 2);

    expect(res.condition).toBe("");
    expect(res.nextParamIdx).toBe(2);
  });
});

describe("Time Entries date filtering uses user timezone", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.query.mockResolvedValue(createQueryResult([]));
  });

  it.each(["flat", "task"])("getMyTimeLogEntries (%s view) filters today/yesterday in user timezone, not DB CURRENT_DATE", async (view) => {
    for (const date_filter of ["today", "yesterday"]) {
      mockedDb.query.mockClear();
      const req = createMockRequest({
        user: { id: "user-1", team_id: "team-1" },
        query: { date_filter, view },
      });
      const res = createMockResponse();

      await TaskWorklogController.getMyTimeLogEntries(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const [sql] = mockedDb.query.mock.calls[0];
      expect(sql).toContain("u_tz.timezone_id");
      expect(sql).not.toContain("CURRENT_DATE");
    }
  });

  it("getMyGroupedEntries filters in user timezone, not DB CURRENT_DATE", async () => {
    const req = createMockRequest({
      user: { id: "user-1", team_id: "team-1" },
      query: { date_filter: "today", group_by: "project" },
    });
    const res = createMockResponse();

    await TaskWorklogController.getMyGroupedEntries(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    const [sql] = mockedDb.query.mock.calls[0];
    expect(sql).toContain("u_tz.timezone_id");
    expect(sql).not.toContain("CURRENT_DATE");
  });

  it("getMyTasksWithLogs filters in user timezone using $3 userId", async () => {
    const req = createMockRequest({
      user: { id: "user-1", team_id: "team-1", team_member_id: "tm-1" },
      query: { date_filter: "yesterday" },
    });
    const res = createMockResponse();

    await TaskWorklogController.getMyTasksWithLogs(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    const [sql] = mockedDb.query.mock.calls[0];
    expect(sql).toContain("WHERE u_tz.id = $3");
    expect(sql).not.toContain("CURRENT_DATE");
  });
});
