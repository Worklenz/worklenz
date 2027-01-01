jest.mock("../services/daily-time-limit.service", () => ({
  __esModule: true,
  checkDailyTimeLimit: jest.fn(),
}));

jest.mock("../services/activity-logs/activity-logs.service", () => ({
  __esModule: true,
  logTimeLogActivity: jest.fn(),
}));

import type { PoolClient } from "pg";
import { checkDailyTimeLimit } from "../services/daily-time-limit.service";
import { logTimeLogActivity } from "../services/activity-logs/activity-logs.service";
import { IActivityLogChangeType } from "../services/activity-logs/interfaces";
import {
  createTimeLog,
  deleteTimeLog,
  updateTimeLog,
} from "../services/task-work-log.service";
import { createQueryResult } from "./utils/db-mock";

const mockedCheckLimit = checkDailyTimeLimit as jest.Mock;
const mockedLogActivity = logTimeLogActivity as jest.Mock;

const TEAM_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TEAM_ID = "99999999-9999-4999-8999-999999999999";
const TASK_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const LOG_ID = "44444444-4444-4444-8444-444444444444";
const STARTED_AT = "2026-10-05T09:00:00.000Z";

function createMockClient(answer: (sql: string, params?: unknown[]) => unknown[]) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      const text = String(sql);
      calls.push({ sql: text, params });
      return createQueryResult(answer(text, params) as any[]);
    }),
    release: jest.fn(),
  } as unknown as PoolClient & { release: jest.Mock };
  return { client, calls };
}

function assertNoTransactionControl(calls: Array<{ sql: string }>, release: jest.Mock) {
  for (const call of calls) {
    expect(call.sql.trim()).not.toMatch(/^(BEGIN|COMMIT|ROLLBACK)\b/i);
  }
  expect(release).not.toHaveBeenCalled();
}

beforeEach(() => {
  mockedCheckLimit.mockReset();
  mockedLogActivity.mockReset();
  mockedCheckLimit.mockResolvedValue({ allowed: true });
});

describe("createTimeLog", () => {
  it("verifies task and active team member, checks daily limit, inserts and logs activity inside caller tx", async () => {
    const { client, calls } = createMockClient(sql => {
      if (sql.includes("FROM tasks t")) return [{ id: TASK_ID }];
      if (sql.includes("FROM team_members tm")) return [{ "?column?": 1 }];
      if (sql.includes("INSERT INTO task_work_log")) return [{ id: LOG_ID }];
      return [];
    });

    const result = await createTimeLog(client, {
      teamId: TEAM_ID,
      taskId: TASK_ID,
      userId: USER_ID,
      timeSpentSeconds: 3600,
      description: "Imported entry",
      startedAt: STARTED_AT,
    });

    expect(result).toEqual({ ok: true, id: LOG_ID });
    assertNoTransactionControl(calls, client.release);

    const taskCheck = calls.find(c => c.sql.includes("FROM tasks t"))!;
    expect(taskCheck.params).toEqual([TASK_ID, TEAM_ID]);

    const memberCheck = calls.find(c => c.sql.includes("FROM team_members tm"))!;
    expect(memberCheck.sql).toContain("tm.active IS TRUE");
    expect(memberCheck.params).toEqual([TEAM_ID, USER_ID]);

    expect(mockedCheckLimit).toHaveBeenCalledWith(
      client,
      TEAM_ID,
      USER_ID,
      [{ start: STARTED_AT, seconds: 3600, isTimedSession: false }],
      []
    );

    const insert = calls.find(c => c.sql.includes("INSERT INTO task_work_log"))!;
    expect(insert.sql).toContain("created_at");
    expect(insert.params).toEqual([3600, "Imported entry", TASK_ID, USER_ID, STARTED_AT]);

    expect(mockedLogActivity).toHaveBeenCalledWith({
      task_id: TASK_ID,
      user_id: USER_ID,
      team_id: TEAM_ID,
      log_type: IActivityLogChangeType.CREATE,
      old_value: null,
      new_value: 3600,
      client,
    });
  });

  it("returns daily_limit and skips insert when checkDailyTimeLimit rejects", async () => {
    mockedCheckLimit.mockResolvedValueOnce({ allowed: false, exceededDay: "2026-10-05", remainingSeconds: 0 });
    const { client, calls } = createMockClient(sql => {
      if (sql.includes("FROM tasks t")) return [{ id: TASK_ID }];
      if (sql.includes("FROM team_members tm")) return [{ "?column?": 1 }];
      return [];
    });

    const result = await createTimeLog(client, {
      teamId: TEAM_ID,
      taskId: TASK_ID,
      userId: USER_ID,
      timeSpentSeconds: 3600,
      startedAt: STARTED_AT,
    });

    expect(result).toEqual({ ok: false, reason: "daily_limit" });
    expect(calls.some(c => c.sql.includes("INSERT INTO task_work_log"))).toBe(false);
    expect(mockedLogActivity).not.toHaveBeenCalled();
    assertNoTransactionControl(calls, client.release);
  });

  it("rejects a task that does not belong to teamId", async () => {
    const { client, calls } = createMockClient(() => []);

    await expect(
      createTimeLog(client, {
        teamId: OTHER_TEAM_ID,
        taskId: TASK_ID,
        userId: USER_ID,
        timeSpentSeconds: 600,
        startedAt: STARTED_AT,
      })
    ).rejects.toThrow("Task not found");

    expect(mockedCheckLimit).not.toHaveBeenCalled();
    expect(calls.some(c => c.sql.includes("INSERT INTO task_work_log"))).toBe(false);
  });

  it("rejects an inactive or missing team member", async () => {
    const { client, calls } = createMockClient(sql => {
      if (sql.includes("FROM tasks t")) return [{ id: TASK_ID }];
      return [];
    });

    await expect(
      createTimeLog(client, {
        teamId: TEAM_ID,
        taskId: TASK_ID,
        userId: USER_ID,
        timeSpentSeconds: 600,
        startedAt: STARTED_AT,
      })
    ).rejects.toThrow(/active member/i);

    expect(mockedCheckLimit).not.toHaveBeenCalled();
    expect(calls.some(c => c.sql.includes("INSERT INTO task_work_log"))).toBe(false);
  });

  it("rejects descriptions longer than 500 characters", async () => {
    const { client, calls } = createMockClient(() => []);

    await expect(
      createTimeLog(client, {
        teamId: TEAM_ID,
        taskId: TASK_ID,
        userId: USER_ID,
        timeSpentSeconds: 60,
        description: "a".repeat(501),
        startedAt: STARTED_AT,
      })
    ).rejects.toThrow(/500 characters/i);

    expect(calls).toHaveLength(0);
  });
});

describe("updateTimeLog", () => {
  it("locks the row for teamId, passes replacedIds to checkDailyTimeLimit, updates and logs activity", async () => {
    const { client, calls } = createMockClient(sql => {
      if (sql.includes("FOR UPDATE OF twl")) {
        return [{
          id: LOG_ID,
          task_id: TASK_ID,
          user_id: USER_ID,
          logged_by_timer: true,
          time_spent: "1800",
        }];
      }
      if (sql.includes("UPDATE task_work_log")) return [{ id: LOG_ID }];
      return [];
    });

    const result = await updateTimeLog(client, {
      teamId: TEAM_ID,
      id: LOG_ID,
      timeSpentSeconds: 5400,
      description: "Updated",
      startedAt: STARTED_AT,
    });

    expect(result).toEqual({ ok: true, id: LOG_ID });
    assertNoTransactionControl(calls, client.release);

    const lock = calls.find(c => c.sql.includes("FOR UPDATE OF twl"))!;
    expect(lock.params).toEqual([LOG_ID, TEAM_ID]);

    expect(mockedCheckLimit).toHaveBeenCalledWith(
      client,
      TEAM_ID,
      USER_ID,
      [{ start: STARTED_AT, seconds: 5400, isTimedSession: true }],
      [LOG_ID]
    );

    const update = calls.find(c => c.sql.includes("UPDATE task_work_log"))!;
    expect(update.params).toEqual([LOG_ID, 5400, "Updated", STARTED_AT]);

    expect(mockedLogActivity).toHaveBeenCalledWith({
      task_id: TASK_ID,
      user_id: USER_ID,
      team_id: TEAM_ID,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "1800",
      new_value: 5400,
      client,
    });
  });

  it("returns daily_limit and does not update when limit is exceeded", async () => {
    mockedCheckLimit.mockResolvedValueOnce({ allowed: false });
    const { client, calls } = createMockClient(sql => {
      if (sql.includes("FOR UPDATE OF twl")) {
        return [{
          id: LOG_ID,
          task_id: TASK_ID,
          user_id: USER_ID,
          logged_by_timer: false,
          time_spent: "1800",
        }];
      }
      return [];
    });

    const result = await updateTimeLog(client, {
      teamId: TEAM_ID,
      id: LOG_ID,
      timeSpentSeconds: 90000,
      startedAt: STARTED_AT,
    });

    expect(result).toEqual({ ok: false, reason: "daily_limit" });
    expect(calls.some(c => c.sql.includes("UPDATE task_work_log"))).toBe(false);
    expect(mockedLogActivity).not.toHaveBeenCalled();
  });

  it("throws when the time log belongs to another team", async () => {
    const { client, calls } = createMockClient(() => []);

    await expect(
      updateTimeLog(client, {
        teamId: OTHER_TEAM_ID,
        id: LOG_ID,
        timeSpentSeconds: 1800,
        startedAt: STARTED_AT,
      })
    ).rejects.toThrow("Time log not found");

    expect(mockedCheckLimit).not.toHaveBeenCalled();
    expect(calls.some(c => c.sql.includes("UPDATE task_work_log"))).toBe(false);
  });
});

describe("deleteTimeLog", () => {
  it("deletes scoped to teamId and logs activity inside caller tx", async () => {
    const { client, calls } = createMockClient(sql => {
      if (sql.includes("DELETE FROM task_work_log")) {
        return [{ task_id: TASK_ID, user_id: USER_ID, time_spent: "1200" }];
      }
      return [];
    });

    await deleteTimeLog(client, { teamId: TEAM_ID, id: LOG_ID });

    assertNoTransactionControl(calls, client.release);
    const del = calls.find(c => c.sql.includes("DELETE FROM task_work_log"))!;
    expect(del.sql).toContain("p.team_id = $2");
    expect(del.params).toEqual([LOG_ID, TEAM_ID]);

    expect(mockedLogActivity).toHaveBeenCalledWith({
      task_id: TASK_ID,
      user_id: USER_ID,
      team_id: TEAM_ID,
      log_type: IActivityLogChangeType.DELETE,
      old_value: "1200",
      new_value: null,
      client,
    });
  });

  it("throws when deleting a log from another team", async () => {
    const { client } = createMockClient(() => []);

    await expect(
      deleteTimeLog(client, { teamId: OTHER_TEAM_ID, id: LOG_ID })
    ).rejects.toThrow("Time log not found");

    expect(mockedLogActivity).not.toHaveBeenCalled();
  });
});
