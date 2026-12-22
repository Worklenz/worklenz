const mockStatements: string[] = [];
const mockClient = {
  query: jest.fn(async (sql: string) => {
    mockStatements.push(String(sql).replace(/\s+/g, " ").trim());
    if (/INSERT INTO task_work_log/.test(sql)) return { rows: [{ id: "log-1", task_id: "task-1", time_spent: 3600 }] };
    return { rows: [] };
  }),
  release: jest.fn(),
};

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { connect: jest.fn(async () => mockClient), query: jest.fn(async () => ({ rows: [], rowCount: 0 })) },
}));

const mockAssertEditable = jest.fn();
const mockCreateWeekGuard = jest.fn(async () => ({ active: true, assertEditable: mockAssertEditable }));
jest.mock("../services/timesheets/write-guard.service", () => {
  const actual = jest.requireActual("../services/timesheets/write-guard.service");
  return { ...actual, createWeekGuard: (...args: unknown[]) => (mockCreateWeekGuard as jest.Mock)(...args) };
});

const mockCheckDailyTimeLimit = jest.fn(async () => ({ allowed: true }));
jest.mock("../services/daily-time-limit.service", () => ({
  checkDailyTimeLimit: (...args: unknown[]) => (mockCheckDailyTimeLimit as jest.Mock)(...args),
}));
jest.mock("../services/activity-logs/activity-logs.service", () => ({ logTimeLogActivity: jest.fn() }));

const mockGetProjectStart = jest.fn();
const mockGetBackdate = jest.fn();
jest.mock("../shared/timelog-project-date-restriction", () => ({
  getProjectStartDateViolation: (...args: unknown[]) => mockGetProjectStart(...args),
}));
jest.mock("../shared/timelog-backdate-restriction", () => ({
  getBackdateViolation: (...args: unknown[]) => mockGetBackdate(...args),
}));

import { IPassportSession } from "../interfaces/passport-session";
import { TimesheetLockedError } from "../services/timesheets/write-guard.service";
import { createTimeLogs } from "../services/task-work-log.service";
import { checkTimeLogDates } from "../services/task-work-log-checks.service";

const TASK_TEAM = "00000000-0000-4000-8000-00000000000b";
const user = { id: "user-1", team_id: "00000000-0000-4000-8000-00000000000a" } as IPassportSession;
const entry = { id: "task-1", seconds_spent: 3600, formatted_start: "2026-04-02T10:00:00.000Z" };

describe("S3a time-log service", () => {
  beforeEach(() => {
    mockStatements.length = 0;
    jest.clearAllMocks();
    mockAssertEditable.mockResolvedValue(undefined);
    mockCheckDailyTimeLimit.mockResolvedValue({ allowed: true });
  });

  it("uses the team it is given (the task's team), for the guard and the daily limit", async () => {
    const outcome = await createTimeLogs({ user, teamId: TASK_TEAM }, [entry]);

    expect(outcome.status).toBe(200);
    expect(outcome.emitTaskIds).toEqual(["task-1"]);
    expect(mockCreateWeekGuard).toHaveBeenCalledWith(mockClient, TASK_TEAM);
    expect(mockCheckDailyTimeLimit).toHaveBeenCalledWith(mockClient, TASK_TEAM, "user-1", expect.any(Array), []);
  });

  it("never reads or writes users.active_team", async () => {
    await createTimeLogs({ user, teamId: TASK_TEAM }, [entry]);
    expect(mockStatements.filter(s => /active_team|UPDATE users/i.test(s))).toEqual([]);
  });

  it("answers 409 TIMESHEET_LOCKED, rolls back and writes nothing when the week is locked", async () => {
    mockAssertEditable.mockRejectedValue(new TimesheetLockedError("2026-03-21", "submitted"));

    const outcome = await createTimeLogs({ user, teamId: TASK_TEAM }, [entry]);

    expect(outcome.status).toBe(409);
    expect(outcome.body.done).toBe(false);
    expect(outcome.body.body).toMatchObject({ code: "TIMESHEET_LOCKED", status: "submitted" });
    expect(outcome.emitTaskIds).toEqual([]);
    expect(mockStatements).toContain("ROLLBACK");
    expect(mockStatements.some(s => /INSERT INTO task_work_log/.test(s))).toBe(false);
    expect(mockClient.release).toHaveBeenCalled();
  });

  it("answers 400 DAILY_TIME_LIMIT_EXCEEDED after the guard, without inserting", async () => {
    mockCheckDailyTimeLimit.mockResolvedValue({ allowed: false, remainingSeconds: 5400, exceededDay: "2026-04-02" } as never);

    const outcome = await createTimeLogs({ user, teamId: TASK_TEAM }, [entry]);

    expect(outcome.status).toBe(400);
    expect(outcome.body.body).toMatchObject({ code: "DAILY_TIME_LIMIT_EXCEEDED", remaining_formatted: "1h 30m" });
    expect(mockAssertEditable.mock.invocationCallOrder[0]).toBeLessThan(mockCheckDailyTimeLimit.mock.invocationCallOrder[0]);
    expect(mockStatements.some(s => /INSERT INTO task_work_log/.test(s))).toBe(false);
  });

  it("rethrows an error that is not a lock, after rolling back", async () => {
    mockAssertEditable.mockRejectedValue(new Error("boom"));
    await expect(createTimeLogs({ user, teamId: TASK_TEAM }, [entry])).rejects.toThrow("boom");
    expect(mockStatements).toContain("ROLLBACK");
  });
});

describe("S3a checkTimeLogDates", () => {
  const input = {
    taskId: "task-1",
    workLogId: null,
    formattedStart: "2026-04-02T10:00:00.000Z",
    userId: "user-1",
    teamId: TASK_TEAM,
  };

  beforeEach(() => {
    mockGetProjectStart.mockReset();
    mockGetBackdate.mockReset();
  });

  it("returns the project-start violation first and skips the backdate rule", async () => {
    mockGetProjectStart.mockResolvedValue("Before project start");
    expect(await checkTimeLogDates(input)).toBe("Before project start");
    expect(mockGetBackdate).not.toHaveBeenCalled();
  });

  it("returns the backdate violation with the explicit team", async () => {
    mockGetProjectStart.mockResolvedValue(null);
    mockGetBackdate.mockResolvedValue("Too far back");
    expect(await checkTimeLogDates(input)).toBe("Too far back");
    expect(mockGetBackdate).toHaveBeenCalledWith(input.formattedStart, "user-1", TASK_TEAM, null);
  });

  it("returns null when the date is allowed", async () => {
    mockGetProjectStart.mockResolvedValue(null);
    mockGetBackdate.mockResolvedValue(null);
    expect(await checkTimeLogDates(input)).toBeNull();
  });
});
