/**
 * S3 acceptance: every time-log write path, with the timesheet week lock on and off.
 * The database is a fake that answers by statement; "locked" means the person's timesheet for the
 * week of 21-27 March 2026 (UTC) is Submitted.
 */
const mockWorld = {
  on: true,
  status: "submitted",
  lockApproved: true,
  lockedFrom: "2026-03-21T00:00:00Z",
  lockedTo: "2026-03-28T00:00:00Z",
  logRow: {} as Record<string, unknown>,
  timerRow: {} as Record<string, unknown>,
  calls: [] as string[],
  writes: [] as Array<{ sql: string; params: unknown[] }>,
  commits: 0,
  rollbacks: 0,
};

const mockQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
  const w = mockWorld;
  w.calls.push(sql);
  if (sql.includes("COMMIT")) w.commits++;
  if (sql.includes("ROLLBACK")) w.rollbacks++;
  if (sql.includes("JOIN timesheet_settings ts ON")) return { rows: w.on ? [{ organization_id: "org-1" }] : [] };
  if (sql.includes("FROM timesheet_settings")) {
    return { rows: [{ enabled: true, approvals_enabled_at: null, week_start_day: 6, weekly_hours: null, count_time_off: true, strict_submit: false, lock_approved: w.lockApproved }] };
  }
  if (sql.includes("FROM timesheet_member_settings")) return { rows: [] };
  if (sql.includes("FROM team_members tm")) return { rows: [{ active_teams: 1, guest_teams: 0 }] };
  if (sql.includes("FOR SHARE")) {
    const at = Date.parse(String(params[2]));
    const inside = at >= Date.parse(w.lockedFrom) && at < Date.parse(w.lockedTo);
    return { rows: inside ? [{ week_start: "2026-03-21", status: w.status }] : [] };
  }
  if (sql.includes("FROM task_timers tt")) return { rows: [{ ...w.timerRow, timesheets_on: w.on }] };
  if (sql.includes("SELECT p.start_date")) return { rows: [{ start_date: null, team_id: "team-1", timesheets_on: w.on }] };
  if (sql.includes("FROM task_work_log") && sql.includes("FOR UPDATE")) return { rows: [w.logRow] };
  if (/^\s*(INSERT INTO task_work_log|UPDATE task_work_log|DELETE\s+FROM task_work_log)/i.test(sql)) {
    w.writes.push({ sql, params });
    return { rows: [{ task_id: "task-1", time_spent: 3600 }] };
  }
  if (/^\s*INSERT INTO task_timers/i.test(sql)) {
    w.writes.push({ sql, params });
    return { rows: [{ start_time: new Date() }] };
  }
  if (/^\s*DELETE FROM task_timers/i.test(sql)) {
    w.writes.push({ sql, params });
    return { rows: [] };
  }
  return { rows: [] };
});
const mockClient = { query: mockQuery, release: jest.fn() };

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: (...args: [string, unknown[]?]) => mockQuery(...args),
    connect: () => Promise.resolve(mockClient),
    pool: { connect: () => Promise.resolve(mockClient) },
  },
}));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { in: jest.fn().mockReturnThis(), emit: jest.fn() } }));
jest.mock("../shared/task-work-log-access", () => ({
  resolveTaskWorkLogManageAccess: jest.fn(async () => ({ canManage: true, user_id: "author-1", team_id: "team-1", task_id: "task-1" })),
  resolveTimeLogMoveDestinationAccess: jest.fn(),
}));
jest.mock("../services/daily-time-limit.service", () => ({
  checkDailyTimeLimit: jest.fn(async () => ({ allowed: true })),
  canWriteDailyTime: jest.fn(async () => true),
  getDailyTimeAllowance: jest.fn(),
}));
jest.mock("../services/activity-logs/activity-logs.service", () => ({ logTimeLogActivity: jest.fn() }));
jest.mock("../socket.io/util", () => ({
  getLoggedInUserIdFromSocket: jest.fn(() => "author-1"),
  log_error: jest.fn(),
  notifyProjectUpdates: jest.fn(),
}));

import TaskWorklogController from "../controllers/task-work-log-controller";
import { importTaskWorklogs, SkippedLockedWorklog } from "../services/imports/commit-helpers";
import { on_task_timer_start } from "../socket.io/commands/on-task-timer-start";
import { on_task_timer_stop } from "../socket.io/commands/on-task-timer-stop";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";
import type { PoolClient } from "pg";
import type { Server, Socket } from "socket.io";

const LOCKED_DAY = "2026-03-24T10:00:00.000Z";
const OPEN_DAY = "2026-04-02T10:00:00.000Z";
const user = { id: "author-1", team_id: "team-1", is_admin: false, owner: false };

const reset = () => {
  jest.clearAllMocks();
  Object.assign(mockWorld, {
    on: true, status: "submitted", lockApproved: true, lockedFrom: "2026-03-21T00:00:00Z", lockedTo: "2026-03-28T00:00:00Z",
    logRow: { task_id: "task-1", user_id: "author-1", logged_by_timer: false, time_spent: 3600, created_at: LOCKED_DAY, team_id: "team-1" },
    timerRow: {}, calls: [], writes: [], commits: 0, rollbacks: 0,
  });
};
const writesTo = (table: string) => mockWorld.writes.filter(w => w.sql.includes(table));
const timesheetQueries = () => mockWorld.calls.filter(sql => /FROM timesheets|FOR SHARE|timesheet_member_settings/.test(sql));
/** Statements that mention timesheets other than as a column folded into a query the path already ran. */
const extraTimesheetStatements = () => mockWorld.calls.filter(sql => /timesheet/.test(sql) && !sql.includes("AS timesheets_on"));
const expectLocked = (res: ReturnType<typeof createMockResponse>) => {
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.body.done).toBe(false);
  // The week is long past, so it is outside the window and My Timesheet cannot open it.
  expect(res.body.body).toEqual({
    code: "TIMESHEET_LOCKED", weekStart: "2026-03-21", status: "submitted",
    ownerId: "author-1", ownerName: null, openable: false,
  });
};

interface PathCase {
  name: string;
  table: string;
  /** Runs the route. `logDate` is the log's stored date, `newDate` the date being written. */
  run: (logDate: string, newDate: string) => Promise<ReturnType<typeof createMockResponse>>;
}

const cases: PathCase[] = [
  {
    name: "create",
    table: "INSERT INTO task_work_log",
    run: async (_old, newDate) => {
      const res = createMockResponse();
      await TaskWorklogController.create(
        createMockRequest({ user, body: { id: "task-1", seconds_spent: 3600, description: "x", formatted_start: newDate } }), res);
      return res;
    },
  },
  {
    name: "update",
    table: "UPDATE task_work_log",
    run: async (oldDate, newDate) => {
      mockWorld.logRow.created_at = oldDate;
      const res = createMockResponse();
      await TaskWorklogController.update(
        createMockRequest({ user, params: { id: "log-1" }, body: { seconds_spent: 3600, description: "x", formatted_start: newDate } }), res);
      return res;
    },
  },
  {
    name: "deleteById",
    table: "DELETE",
    run: async oldDate => {
      mockWorld.logRow.created_at = oldDate;
      const res = createMockResponse();
      await TaskWorklogController.deleteById(createMockRequest({ user, params: { id: "log-1" }, query: { task: "task-1" } }), res);
      return res;
    },
  },
  {
    name: "updateTimeEntry",
    table: "UPDATE task_work_log",
    run: async (oldDate, newDate) => {
      mockWorld.logRow.created_at = oldDate;
      const res = createMockResponse();
      await TaskWorklogController.updateTimeEntry(
        createMockRequest({ user, params: { id: "log-1" }, body: { seconds_spent: 3600, description: "x", formatted_start: newDate } }), res);
      return res;
    },
  },
  {
    name: "deleteTimeEntry",
    table: "DELETE",
    run: async oldDate => {
      mockWorld.logRow.created_at = oldDate;
      const res = createMockResponse();
      await TaskWorklogController.deleteTimeEntry(createMockRequest({ user, params: { id: "log-1" }, query: { task: "task-1" } }), res);
      return res;
    },
  },
  {
    name: "splitTimeEntry",
    table: "INSERT INTO task_work_log",
    run: async (oldDate, newDate) => {
      mockWorld.logRow.created_at = oldDate;
      const res = createMockResponse();
      await TaskWorklogController.splitTimeEntry(
        createMockRequest({
          user, params: { id: "log-1" },
          body: { segment1: { seconds_spent: 1800, formatted_start: newDate }, segment2: { seconds_spent: 1800, formatted_start: newDate } },
        }), res);
      return res;
    },
  },
];

describe.each(cases)("$name", ({ run, table }) => {
  beforeEach(reset);

  it("locked week: 409 TIMESHEET_LOCKED, nothing written, transaction rolled back or never started", async () => {
    const res = await run(LOCKED_DAY, LOCKED_DAY);
    expectLocked(res);
    expect(writesTo(table)).toHaveLength(0);
    expect(mockWorld.commits).toBe(0);
  });

  it("open week: unchanged behaviour (200 and the write happens)", async () => {
    const res = await run(OPEN_DAY, OPEN_DAY);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(writesTo(table).length).toBeGreaterThan(0);
  });

  it("approvals off: unchanged behaviour and no timesheet query runs", async () => {
    mockWorld.on = false;
    const res = await run(LOCKED_DAY, LOCKED_DAY);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(writesTo(table).length).toBeGreaterThan(0);
    expect(timesheetQueries()).toEqual([]);
    expect(mockWorld.calls.filter(sql => sql.includes("timesheet_settings"))).toHaveLength(1);
  });

  it("an Approved week is locked while lock_approved is on and writable when it is off", async () => {
    mockWorld.status = "approved";
    const locked = await run(LOCKED_DAY, LOCKED_DAY);
    expect(locked.status).toHaveBeenCalledWith(409);
    reset();
    mockWorld.status = "approved";
    mockWorld.lockApproved = false;
    const free = await run(LOCKED_DAY, LOCKED_DAY);
    expect(free.status).toHaveBeenCalledWith(200);
  });
});

describe("moving a log between weeks", () => {
  beforeEach(reset);
  const update = cases.find(c => c.name === "update") as PathCase;
  const updateTimeEntry = cases.find(c => c.name === "updateTimeEntry") as PathCase;
  const split = cases.find(c => c.name === "splitTimeEntry") as PathCase;

  it.each([update, updateTimeEntry])("$name: from an open week into a locked week is 409", async ({ run }) => {
    expectLocked(await run(OPEN_DAY, LOCKED_DAY));
  });

  it.each([update, updateTimeEntry])("$name: from a locked week into an open week is 409", async ({ run }) => {
    expectLocked(await run(LOCKED_DAY, OPEN_DAY));
  });

  it.each([update, updateTimeEntry])("$name: between two open weeks is allowed", async ({ run }) => {
    expect((await run(OPEN_DAY, "2026-04-09T10:00:00.000Z")).status).toHaveBeenCalledWith(200);
  });

  it("split: the original date or either new segment in a locked week is 409", async () => {
    expectLocked(await split.run(LOCKED_DAY, OPEN_DAY));
    reset();
    expectLocked(await split.run(OPEN_DAY, LOCKED_DAY));
  });
});

describe("the lock check runs before the daily-limit check", () => {
  beforeEach(reset);
  it("create does not reach checkDailyTimeLimit for a locked week", async () => {
    const { checkDailyTimeLimit } = jest.requireMock("../services/daily-time-limit.service");
    await (cases[0] as PathCase).run(LOCKED_DAY, LOCKED_DAY);
    expect(checkDailyTimeLimit).not.toHaveBeenCalled();
  });
});

describe("timer", () => {
  const socket = () => ({ emit: jest.fn(), to: jest.fn().mockReturnThis() }) as unknown as Socket & { emit: jest.Mock };
  const io = {} as Server;
  const emitted = (s: { emit: jest.Mock }) => s.emit.mock.calls.map(([event, payload]) => ({ event, payload }));
  const FRIDAY_22 = "2026-03-27T16:30:00.000Z"; // 22:00 in Asia/Colombo, inside the locked week

  beforeEach(() => {
    reset();
    mockWorld.timerRow = { start_time: FRIDAY_22, time_spent: 4 * 3600, team_id: "team-1" };
  });

  describe("start", () => {
    const start = (s: Socket) => on_task_timer_start(io, s, JSON.stringify({ task_id: "task-1" }));
    const lockCurrentWeek = () => {
      mockWorld.lockedFrom = "2020-01-01T00:00:00Z";
      mockWorld.lockedTo = "2100-01-01T00:00:00Z";
    };

    it("is refused when the current week is locked: the timer is not created", async () => {
      lockCurrentWeek();
      const s = socket();
      await start(s);
      expect(writesTo("INSERT INTO task_timers")).toHaveLength(0);
      const events = emitted(s);
      const refusal = events.find(e => e.event === "timer-error")?.payload;
      expect(refusal).toMatchObject({ code: "TIMESHEET_LOCKED", weekStart: "2026-03-21", timesheetStatus: "submitted", openable: false });
    });

    it("starts normally when the current week is open", async () => {
      const s = socket();
      await start(s);
      expect(writesTo("INSERT INTO task_timers")).toHaveLength(1);
    });

    it("starts normally when approvals are off, with no timesheet query", async () => {
      lockCurrentWeek();
      mockWorld.on = false;
      const s = socket();
      await start(s);
      expect(writesTo("INSERT INTO task_timers")).toHaveLength(1);
      expect(extraTimesheetStatements()).toEqual([]);
    });
  });

  describe("stop", () => {
    const stop = (s: Socket, extra: Record<string, unknown> = {}) =>
      on_task_timer_stop(io, s, JSON.stringify({ task_id: "6f1f2c3a-1b2c-4d5e-8f90-a1b2c3d4e5f6", ...extra }));

    it("a timer started Friday 22:00 in a week that became submitted: 409 with canSaveToday, timer kept", async () => {
      const s = socket();
      await stop(s);
      const reply = emitted(s)[0].payload as Record<string, unknown>;
      expect(reply).toMatchObject({
        code: "TIMESHEET_LOCKED", status: 409, canSaveToday: true, weekStart: "2026-03-21",
        timesheetStatus: "submitted", openable: false, start_time: FRIDAY_22,
      });
      expect(writesTo("INSERT INTO task_work_log")).toHaveLength(0);
      expect(writesTo("DELETE FROM task_timers")).toHaveLength(0);
      expect(mockWorld.rollbacks).toBeGreaterThan(0);
      expect(mockWorld.commits).toBe(0);
    });

    it("save-today: a log dated now (the current open week) is created and the timer is removed", async () => {
      const before = Date.now();
      const s = socket();
      await stop(s, { save_today: true });
      const insert = writesTo("INSERT INTO task_work_log");
      expect(insert).toHaveLength(1);
      const createdAt = insert[0].params[3] as Date;
      expect(createdAt).toBeInstanceOf(Date);
      expect(createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(writesTo("DELETE FROM task_timers")).toHaveLength(1);
      expect(mockWorld.commits).toBe(1);
    });

    it("save-today over the daily limit says so, so the retry can stay dated today", async () => {
      const { checkDailyTimeLimit } = jest.requireMock("../services/daily-time-limit.service");
      checkDailyTimeLimit.mockResolvedValueOnce({ allowed: false, remainingSeconds: 3600, exceededDay: "2026-04-02" });
      const s = socket();
      await stop(s, { save_today: true });
      expect(emitted(s)[0].payload).toMatchObject({ over_limit: true, save_today: true });
      expect(writesTo("INSERT INTO task_work_log")).toHaveLength(0);
    });

    it("save-today into a week that is also locked is refused and cannot be offered again", async () => {
      mockWorld.lockedFrom = "2020-01-01T00:00:00Z";
      mockWorld.lockedTo = "2100-01-01T00:00:00Z";
      const s = socket();
      await stop(s, { save_today: true });
      expect(emitted(s)[0].payload).toMatchObject({ code: "TIMESHEET_LOCKED", canSaveToday: false });
      expect(writesTo("INSERT INTO task_work_log")).toHaveLength(0);
    });

    it("open week: the log keeps the timer's start date (unchanged behaviour)", async () => {
      mockWorld.timerRow = { start_time: OPEN_DAY, time_spent: 3600, team_id: "team-1" };
      const s = socket();
      await stop(s);
      expect(writesTo("INSERT INTO task_work_log")[0].params[3]).toBe(OPEN_DAY);
      expect(mockWorld.commits).toBe(1);
    });

    it("approvals off: unchanged behaviour and no timesheet query", async () => {
      mockWorld.on = false;
      const s = socket();
      await stop(s);
      expect(writesTo("INSERT INTO task_work_log")[0].params[3]).toBe(FRIDAY_22);
      expect(extraTimesheetStatements()).toEqual([]);
    });
  });
});

describe("Jira importTaskWorklogs", () => {
  beforeEach(reset);
  const raw = {
    __jira_worklogs: [
      { author: "a", started: "2026-03-24T10:00:00.000Z", timeSpentSeconds: 3600 }, // locked week
      { author: "b", started: "2026-04-02T10:00:00.000Z", timeSpentSeconds: 1800 }, // open week
      { author: "c", started: "2026-03-26T09:00:00.000Z", timeSpentSeconds: 900 }, // locked week
    ],
  };
  const run = async (skipped?: SkippedLockedWorklog[]) => {
    const client = { query: (sql: string, params?: unknown[]) => mockQuery(sql, params) } as unknown as PoolClient;
    mockQuery.mockImplementationOnce(async () => ({ rows: [{ team_id: "team-1", timesheets_on: mockWorld.on }] })); // the team lookup
    return importTaskWorklogs(client, "task-1", raw, "author-1", skipped);
  };

  it("mixed weeks: locked ones are skipped and listed, the rest import", async () => {
    const skipped: SkippedLockedWorklog[] = [];
    expect(await run(skipped)).toBe(1);
    expect(writesTo("INSERT INTO task_work_log")).toHaveLength(1);
    expect(skipped).toEqual([
      { taskId: "task-1", loggedAt: "2026-03-24T10:00:00.000Z", seconds: 3600, weekStart: "2026-03-21", status: "submitted" },
      { taskId: "task-1", loggedAt: "2026-03-26T09:00:00.000Z", seconds: 900, weekStart: "2026-03-21", status: "submitted" },
    ]);
  });

  it("without a collector it still skips, and the return value stays a plain count", async () => {
    expect(await run()).toBe(1);
  });

  it("approvals off: everything imports and no timesheet query runs", async () => {
    mockWorld.on = false;
    const skipped: SkippedLockedWorklog[] = [];
    expect(await run(skipped)).toBe(3);
    expect(skipped).toEqual([]);
    expect(extraTimesheetStatements()).toEqual([]);
  });
});
