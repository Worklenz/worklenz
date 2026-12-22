/**
 * S3a baseline: the status code, response body and executed SQL of the six time-log write routes,
 * for every outcome the controller can produce today. Written against the controller BEFORE the
 * time-log service was extracted; the extraction must not change any snapshot.
 *
 * The database is a fake that answers by statement. "Locked" means the author's timesheet for the
 * week of 21-27 March 2026 (UTC) is Submitted.
 */
const mockWorld = {
  guardOn: false,
  lockedStatus: "submitted",
  logRow: {} as Record<string, unknown>,
  access: { canManage: true, user_id: "author-1", team_id: "team-1", task_id: "task-1" } as Record<string, unknown> | null,
  moveAccess: { ok: true, destination: { task_id: "task-2" } } as Record<string, unknown>,
  dailyAllowed: true,
  statements: [] as Array<{ sql: string; params?: unknown[] }>,
};

const normalize = (sql: string) => sql.replace(/\s+/g, " ").trim();
const WRITE = /^\s*(INSERT|UPDATE|DELETE)\b/i;

const mockQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
  const w = mockWorld;
  w.statements.push(WRITE.test(sql) ? { sql: normalize(sql), params } : { sql: normalize(sql) });
  if (sql.includes("JOIN timesheet_settings ts ON")) return { rows: w.guardOn ? [{ organization_id: "org-1" }] : [] };
  if (sql.includes("FROM timesheet_settings")) {
    return { rows: [{ enabled: true, approvals_enabled_at: null, week_start_day: 6, weekly_hours: null, count_time_off: true, strict_submit: false, lock_approved: true }] };
  }
  if (sql.includes("FROM timesheet_member_settings")) return { rows: [] };
  if (sql.includes("FROM team_members tm")) return { rows: [{ active_teams: 1, guest_teams: 0 }] };
  if (sql.includes("FOR SHARE")) {
    const at = Date.parse(String(params[2]));
    const inside = at >= Date.parse("2026-03-21T00:00:00Z") && at < Date.parse("2026-03-28T00:00:00Z");
    return { rows: inside ? [{ week_start: "2026-03-21", status: w.lockedStatus }] : [] };
  }
  if (sql.includes("FROM users u")) return { rows: [{ timezone: "UTC" }] };
  if (sql.includes("SELECT id, status, version")) return { rows: [{ id: "ts-1", status: "open", version: 1, submitted_at: null, decided_at: null }] };
  if (sql.includes("FROM task_work_log") && sql.includes("FOR UPDATE")) return { rows: w.logRow && Object.keys(w.logRow).length ? [w.logRow] : [] };
  if (/^\s*INSERT INTO task_work_log/i.test(sql)) {
    return { rows: [{ id: `log-new-${params[2] ?? ""}`, task_id: params[2], time_spent: params[0], created_at: params[4] }] };
  }
  if (/^\s*UPDATE task_work_log/i.test(sql)) return { rows: [{ task_id: params[4] ?? "task-1" }] };
  if (/^\s*DELETE\s+FROM task_work_log/i.test(sql)) return { rows: [{ task_id: "task-1", time_spent: 3600 }] };
  return { rows: [] };
});
const mockClient = { query: mockQuery, release: jest.fn() };

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: (...args: [string, unknown[]?]) => mockQuery(...args),
    connect: () => Promise.resolve(mockClient),
  },
}));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { in: jest.fn().mockReturnThis(), emit: jest.fn() } }));
jest.mock("../shared/task-work-log-access", () => ({
  resolveTaskWorkLogManageAccess: jest.fn(async () => mockWorld.access),
  resolveTimeLogMoveDestinationAccess: jest.fn(async () => mockWorld.moveAccess),
}));
jest.mock("../services/daily-time-limit.service", () => ({
  checkDailyTimeLimit: jest.fn(async () =>
    mockWorld.dailyAllowed
      ? { allowed: true }
      : { allowed: false, exceededDay: "2026-03-24", remainingSeconds: 5400 }
  ),
  canWriteDailyTime: jest.fn(async () => true),
  getDailyTimeAllowance: jest.fn(),
}));
jest.mock("../services/activity-logs/activity-logs.service", () => ({ logTimeLogActivity: jest.fn() }));

import TaskWorklogController from "../controllers/task-work-log-controller";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

const LOCKED_DAY = "2026-03-24T10:00:00.000Z";
const OPEN_DAY = "2026-04-02T10:00:00.000Z";
const user = { id: "author-1", team_id: "team-1", is_admin: false, owner: false };
const admin = { id: "admin-1", team_id: "team-1", is_admin: true, owner: false };

const reset = () => {
  jest.clearAllMocks();
  mockWorld.guardOn = false;
  mockWorld.lockedStatus = "submitted";
  mockWorld.access = { canManage: true, user_id: "author-1", team_id: "team-1", task_id: "task-1" };
  mockWorld.moveAccess = { ok: true, destination: { task_id: "task-2" } };
  mockWorld.dailyAllowed = true;
  mockWorld.logRow = { task_id: "task-1", user_id: "author-1", logged_by_timer: false, time_spent: 3600, created_at: OPEN_DAY, team_id: "team-1" };
  mockWorld.statements = [];
};

type Controller = (req: unknown, res: unknown) => Promise<unknown>;
const capture = async (run: Controller, req: unknown) => {
  const res = createMockResponse();
  await run(req, res);
  return { status: res.statusCode, body: JSON.parse(JSON.stringify(res.body ?? null)), statements: mockWorld.statements };
};

const ctl = TaskWorklogController as unknown as Record<string, Controller>;
const call = (name: string, req: Record<string, unknown>) => capture(ctl[name].bind(TaskWorklogController), createMockRequest(req));

describe("create", () => {
  beforeEach(reset);
  const body = { id: "task-1", seconds_spent: 3600, description: "work", formatted_start: OPEN_DAY };

  it("200 single entry", async () => expect(await call("create", { user, body })).toMatchSnapshot());
  it("200 several entries", async () =>
    expect(await call("create", { user, body: { entries: [
      { id: "task-1", seconds_spent: 1800, formatted_start: OPEN_DAY },
      { id: "task-2", seconds_spent: 900, formatted_start: OPEN_DAY, description: "b" },
    ] } })).toMatchSnapshot());
  it("400 daily limit exceeded", async () => {
    mockWorld.dailyAllowed = false;
    expect(await call("create", { user, body })).toMatchSnapshot();
  });
  it("409 locked week (approvals on)", async () => {
    mockWorld.guardOn = true;
    expect(await call("create", { user, body: { ...body, formatted_start: LOCKED_DAY } })).toMatchSnapshot();
  });
  it("200 open week (approvals on)", async () => {
    mockWorld.guardOn = true;
    expect(await call("create", { user, body })).toMatchSnapshot();
  });
});

describe("update (task drawer)", () => {
  beforeEach(reset);
  const body = { seconds_spent: 3600, description: "x", formatted_start: OPEN_DAY };
  const req = { user, params: { id: "log-1" }, body };

  it("403 no manage access", async () => {
    mockWorld.access = { canManage: false };
    expect(await call("update", req)).toMatchSnapshot();
  });
  it("404 log not found", async () => {
    mockWorld.logRow = {};
    expect(await call("update", req)).toMatchSnapshot();
  });
  it("200 plain update", async () => expect(await call("update", req)).toMatchSnapshot());
  it("200 moved to another task", async () =>
    expect(await call("update", { ...req, body: { ...body, new_task_id: "task-2" } })).toMatchSnapshot());
  it("403 move destination denied", async () => {
    mockWorld.moveAccess = { ok: false, status: 403, message: "You do not have access to the destination task." };
    expect(await call("update", { ...req, body: { ...body, new_task_id: "task-2" } })).toMatchSnapshot();
  });
  it("400 daily limit exceeded", async () => {
    mockWorld.dailyAllowed = false;
    expect(await call("update", req)).toMatchSnapshot();
  });
  it("409 moving into a locked week", async () => {
    mockWorld.guardOn = true;
    expect(await call("update", { ...req, body: { ...body, formatted_start: LOCKED_DAY } })).toMatchSnapshot();
  });
  it("409 moving out of a locked week", async () => {
    mockWorld.guardOn = true;
    mockWorld.logRow.created_at = LOCKED_DAY;
    expect(await call("update", req)).toMatchSnapshot();
  });
  it("200 open to open (approvals on)", async () => {
    mockWorld.guardOn = true;
    expect(await call("update", req)).toMatchSnapshot();
  });
});

describe("deleteById (task drawer)", () => {
  beforeEach(reset);
  const req = { user, params: { id: "log-1" }, query: { task: "task-1" } };

  it("403 no manage access", async () => {
    mockWorld.access = { canManage: false };
    expect(await call("deleteById", req)).toMatchSnapshot();
  });
  it("400 task does not match the log", async () =>
    expect(await call("deleteById", { ...req, query: { task: "task-other" } })).toMatchSnapshot());
  it("200 approvals off", async () => expect(await call("deleteById", req)).toMatchSnapshot());
  it("200 approvals on, open week", async () => {
    mockWorld.guardOn = true;
    expect(await call("deleteById", req)).toMatchSnapshot();
  });
  it("409 approvals on, locked week", async () => {
    mockWorld.guardOn = true;
    mockWorld.logRow.created_at = LOCKED_DAY;
    expect(await call("deleteById", req)).toMatchSnapshot();
  });
});

describe("updateTimeEntry (Time Entries page)", () => {
  beforeEach(reset);
  const body = { seconds_spent: 3600, description: "x", formatted_start: OPEN_DAY };
  const req = { user, params: { id: "log-1" }, body };

  it("403 not the author", async () => {
    mockWorld.logRow = {};
    expect(await call("updateTimeEntry", req)).toMatchSnapshot();
  });
  it("200 own entry", async () => expect(await call("updateTimeEntry", req)).toMatchSnapshot());
  it("200 admin edits another member's entry", async () =>
    expect(await call("updateTimeEntry", { ...req, user: admin })).toMatchSnapshot());
  it("400 daily limit exceeded", async () => {
    mockWorld.dailyAllowed = false;
    expect(await call("updateTimeEntry", req)).toMatchSnapshot();
  });
  it("409 moving into a locked week", async () => {
    mockWorld.guardOn = true;
    expect(await call("updateTimeEntry", { ...req, body: { ...body, formatted_start: LOCKED_DAY } })).toMatchSnapshot();
  });
  it("409 moving out of a locked week", async () => {
    mockWorld.guardOn = true;
    mockWorld.logRow.created_at = LOCKED_DAY;
    expect(await call("updateTimeEntry", req)).toMatchSnapshot();
  });
});

describe("deleteTimeEntry (Time Entries page)", () => {
  beforeEach(reset);
  const req = { user, params: { id: "log-1" }, query: { task: "task-1" } };

  it("403 not the author (approvals off, nothing deleted)", async () => {
    mockQuery.mockImplementationOnce(async (sql: string, params: unknown[] = []) => {
      mockWorld.statements.push({ sql: normalize(sql), params });
      return { rows: [] };
    });
    expect(await call("deleteTimeEntry", req)).toMatchSnapshot();
  });
  it("200 approvals off", async () => expect(await call("deleteTimeEntry", req)).toMatchSnapshot());
  it("200 approvals on, open week", async () => {
    mockWorld.guardOn = true;
    expect(await call("deleteTimeEntry", req)).toMatchSnapshot();
  });
  it("409 approvals on, locked week", async () => {
    mockWorld.guardOn = true;
    mockWorld.logRow.created_at = LOCKED_DAY;
    expect(await call("deleteTimeEntry", req)).toMatchSnapshot();
  });
});

describe("splitTimeEntry (Time Entries page)", () => {
  beforeEach(reset);
  const body = {
    segment1: { seconds_spent: 1800, formatted_start: OPEN_DAY, description: "night" },
    segment2: { seconds_spent: 1800, formatted_start: "2026-04-03T00:00:00.000Z" },
  };
  const req = { user, params: { id: "log-1" }, body };

  it("400 invalid segments", async () =>
    expect(await call("splitTimeEntry", { ...req, body: { segment1: { seconds_spent: 1 }, segment2: body.segment2 } })).toMatchSnapshot());
  it("403 not the author", async () => {
    mockWorld.logRow = {};
    expect(await call("splitTimeEntry", req)).toMatchSnapshot();
  });
  it("200 split", async () => expect(await call("splitTimeEntry", req)).toMatchSnapshot());
  it("400 daily limit exceeded", async () => {
    mockWorld.dailyAllowed = false;
    expect(await call("splitTimeEntry", req)).toMatchSnapshot();
  });
  it("409 original date in a locked week", async () => {
    mockWorld.guardOn = true;
    mockWorld.logRow.created_at = LOCKED_DAY;
    expect(await call("splitTimeEntry", req)).toMatchSnapshot();
  });
  it("409 a new segment in a locked week", async () => {
    mockWorld.guardOn = true;
    expect(await call("splitTimeEntry", { ...req, body: { ...body, segment2: { seconds_spent: 1800, formatted_start: LOCKED_DAY } } })).toMatchSnapshot();
  });
});
