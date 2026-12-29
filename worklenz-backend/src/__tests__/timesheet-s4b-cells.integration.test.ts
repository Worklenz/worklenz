// Legacy plan checks only apply to cloud deployments; self-hosted grants Business to everyone.
process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

let mockPool: { query: (...args: unknown[]) => unknown; connect: () => unknown } | undefined;
jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: (...args: unknown[]) => (mockPool as NonNullable<typeof mockPool>).query(...args),
    connect: () => (mockPool as NonNullable<typeof mockPool>).connect(),
  },
}));
jest.mock("../shared/paddle-utils");
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));
jest.mock("../services/activity-logs/activity-logs.service", () => ({ logTimeLogActivity: jest.fn() }));

// The decision leaves are covered by the access-parity test and their own suites. Here they allow
// everything, except the pieces a test turns on: date rules, the daily limit and project access.
const mockProjectDateViolation = jest.fn();
const mockBackdateViolation = jest.fn();
const mockDailyLimit = jest.fn();
jest.mock("../shared/timelog-project-date-restriction", () => ({
  getProjectStartDateViolation: (...args: unknown[]) => mockProjectDateViolation(...args),
}));
jest.mock("../shared/timelog-backdate-restriction", () => ({
  getBackdateViolation: (...args: unknown[]) => mockBackdateViolation(...args),
}));
jest.mock("../services/daily-time-limit.service", () => ({
  checkDailyTimeLimit: (...args: unknown[]) => mockDailyLimit(...args),
}));
jest.mock("../shared/project-role-permissions", () => ({
  checkProjectRolePermission: jest.fn(async () => ({ allowed: true })),
  checkTaskRolePermission: jest.fn(),
}));
jest.mock("../middlewares/verify-project-access", () => ({ userHasProjectAccessInTeam: jest.fn(async () => true) }));
jest.mock("../shared/assignee-task-scope", () => ({
  ...jest.requireActual("../shared/assignee-task-scope"),
  canUserAccessTaskDetail: jest.fn(async () => true),
  canUserEditTask: jest.fn(async () => true),
}));

import { randomUUID } from "crypto";
import path from "path";
import { Pool } from "pg";
import { IPassportSession } from "../interfaces/passport-session";
import { saveCells } from "../services/timesheets/cells.service";
import { submitWeek } from "../services/timesheets/submit.service";
import { TimesheetApiError } from "../services/timesheets/timesheet-errors";
import { addDays } from "../shared/task-hours";
import { snapToWeekStart } from "../shared/timesheet-week";

interface Migration {
  up(pgm: { sql(statement: string): void }): void;
}
const loadMigration = (name: string): Migration =>
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require(path.join(__dirname, "../../database/pg-migrations", name));

// Must point to a disposable database. Application DB_* credentials are never used.
const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;
const MIN = 60;

integration("timesheet S4b cell saves (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s4b_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let teamA: string;
  let teamB: string;
  let teamC: string; // the user is not a member
  let userId: string;
  let otherUserId: string;
  let taskA: string;
  let taskA2: string;
  let taskB: string;
  let taskC: string;

  const id = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0].id as string;
  const session = (): IPassportSession =>
    ({ id: userId, organization_id: orgId, team_id: teamA, subscription_type: "PADDLE", plan_name: "Business Plan" }) as unknown as IPassportSession;

  const todayUtc = new Date().toISOString().slice(0, 10);
  const weekAt = (offset: number) => addDays(snapToWeekStart(todayUtc, 1), offset * 7);
  const WEEK = weekAt(-1);
  const day = (n: number) => addDays(WEEK, n);
  const noon = (n: number) => `${day(n)}T12:00:00.000Z`;

  const insertLog = (task: string, n: number, seconds: number, user = userId, hour = 10) =>
    id("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4) RETURNING id", [
      task, user, seconds, `${day(n)}T${String(hour).padStart(2, "0")}:00:00Z`,
    ]);
  const logsOn = async (task: string, n: number, user = userId) =>
    (
      await pool.query(
        `SELECT time_spent::int AS seconds, created_at FROM task_work_log
          WHERE task_id = $1 AND user_id = $2 AND created_at >= $3 AND created_at < $4 ORDER BY created_at`,
        [task, user, `${day(n)}T00:00:00Z`, `${day(n + 1)}T00:00:00Z`]
      )
    ).rows.map(r => ({ seconds: r.seconds as number, createdAt: new Date(r.created_at as string).toISOString() }));
  const activeTeam = async () => (await pool.query("SELECT active_team FROM users WHERE id = $1", [userId])).rows[0].active_team as string;
  const setStatus = (status: string) =>
    pool.query(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status)
       VALUES ($1, $2, $3::date, 'UTC', $3::timestamptz, $3::timestamptz + INTERVAL '7 days', $4)
       ON CONFLICT (user_id, organization_id, week_start) DO UPDATE SET status = EXCLUDED.status`,
      [userId, orgId, WEEK, status]
    );
  const cell = (taskId: string, n: number, seconds: number) => ({ taskId, date: day(n), seconds });

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL });
    await admin.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL, options: `-c search_path=${schema},public`, max: 10 });
    mockPool = pool;
    await pool.query(`
      CREATE TABLE organizations (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID, hours_per_day NUMERIC(4,2) DEFAULT 8.0);
      CREATE TABLE timezones (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT NOT NULL);
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, timezone_id UUID REFERENCES timezones(id), active_team UUID);
      CREATE TABLE teams (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, organization_id UUID REFERENCES organizations(id));
      CREATE TABLE roles (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT NOT NULL, owner BOOLEAN DEFAULT FALSE, admin_role BOOLEAN DEFAULT FALSE);
      CREATE TABLE team_members (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID, team_id UUID, role_id UUID,
        reports_to_member_id UUID, is_guest BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT '2000-01-01T00:00:00Z');
      CREATE TABLE projects (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, color_code TEXT, team_id UUID);
      CREATE TABLE tasks (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, billable BOOLEAN DEFAULT TRUE, project_id UUID, parent_task_id UUID);
      CREATE TABLE task_work_log (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), time_spent NUMERIC NOT NULL DEFAULT 0,
        task_id UUID NOT NULL, user_id UUID NOT NULL, description TEXT, logged_by_timer BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE task_timers (task_id UUID NOT NULL, user_id UUID NOT NULL, start_time TIMESTAMPTZ NOT NULL, PRIMARY KEY (task_id, user_id));
      CREATE TABLE member_time_off (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), team_member_id UUID NOT NULL,
        start_date TIMESTAMPTZ NOT NULL, end_date TIMESTAMPTZ NOT NULL, is_full_day BOOLEAN DEFAULT TRUE, hours_off NUMERIC(4,2),
        status VARCHAR(20) NOT NULL DEFAULT 'approved');
      CREATE TABLE organization_working_days (organization_id UUID UNIQUE NOT NULL, monday BOOLEAN DEFAULT TRUE, tuesday BOOLEAN DEFAULT TRUE,
        wednesday BOOLEAN DEFAULT TRUE, thursday BOOLEAN DEFAULT TRUE, friday BOOLEAN DEFAULT TRUE, saturday BOOLEAN DEFAULT FALSE, sunday BOOLEAN DEFAULT FALSE);
      CREATE TABLE organization_holidays (organization_id UUID NOT NULL, date DATE NOT NULL, is_recurring BOOLEAN DEFAULT FALSE,
        name TEXT NOT NULL, UNIQUE (organization_id, date));
      CREATE TABLE notification_settings (user_id UUID NOT NULL, team_id UUID NOT NULL, PRIMARY KEY (user_id, team_id));
    `);
    const statements: string[] = [];
    const collect = { sql: (s: string) => { statements.push(s); } };
    loadMigration("1796700004000_timesheet_approvals_schema").up(collect);
    loadMigration("1796700005000_timesheet_events_resubmitted").up(collect);
    loadMigration("1796700006000_timesheet_events_metadata").up(collect);
    for (const sql of statements) await pool.query(sql);

    const memberRole = await id("INSERT INTO roles (name) VALUES ('Member') RETURNING id");
    userId = await id("INSERT INTO users (name) VALUES ('Mia Member') RETURNING id");
    otherUserId = await id("INSERT INTO users (name) VALUES ('Omar Other') RETURNING id");
    orgId = await id("INSERT INTO organizations (user_id) VALUES ($1) RETURNING id", [otherUserId]);
    const team = (name: string) => id("INSERT INTO teams (name, organization_id) VALUES ($1, $2) RETURNING id", [name, orgId]);
    teamA = await team("Team A");
    teamB = await team("Team B");
    teamC = await team("Team C");
    for (const t of [teamA, teamB]) await pool.query("INSERT INTO team_members (user_id, team_id, role_id) VALUES ($1, $2, $3)", [userId, t, memberRole]);
    await pool.query("INSERT INTO team_members (user_id, team_id, role_id) VALUES ($1, $2, $3)", [otherUserId, teamC, memberRole]);
    const project = async (team: string) => id("INSERT INTO projects (name, color_code, team_id) VALUES ('P', '#000000', $1) RETURNING id", [team]);
    const task = async (projectId: string, name: string) => id("INSERT INTO tasks (name, project_id) VALUES ($1, $2) RETURNING id", [name, projectId]);
    const [projectA, projectB, projectC] = [await project(teamA), await project(teamB), await project(teamC)];
    taskA = await task(projectA, "A1");
    taskA2 = await task(projectA, "A2");
    taskB = await task(projectB, "B1");
    taskC = await task(projectC, "C1");
  });

  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE task_work_log, task_timers, timesheets CASCADE");
    await pool.query("TRUNCATE timesheet_settings, timesheet_member_settings");
    await pool.query("INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 1)", [orgId]);
    await pool.query("UPDATE users SET active_team = $1 WHERE id = $2", [teamA, userId]);
    mockProjectDateViolation.mockReset().mockResolvedValue(null);
    mockBackdateViolation.mockReset().mockResolvedValue(null);
    mockDailyLimit.mockReset().mockResolvedValue({ allowed: true });
  });

  const save = (cells: unknown) => saveCells(session(), WEEK, cells);
  const only = async (cells: unknown) => (await save(cells)).results[0];

  describe("cell save rules", () => {
    it("empty day, value entered: creates one log for that day (local noon)", async () => {
      const result = await only([cell(taskA, 0, 2 * H)]);
      expect(result).toMatchObject({ ok: true, status: 200, action: "created", seconds: 2 * H });
      expect(await logsOn(taskA, 0)).toEqual([{ seconds: 2 * H, createdAt: noon(0) }]);
    });

    it("one log: updates it to the value, keeping its time; the same value changes nothing", async () => {
      await insertLog(taskA, 0, 1 * H, userId, 9);
      expect(await only([cell(taskA, 0, 3 * H)])).toMatchObject({ ok: true, action: "updated", seconds: 3 * H });
      expect(await logsOn(taskA, 0)).toEqual([{ seconds: 3 * H, createdAt: `${day(0)}T09:00:00.000Z` }]);
      expect(await only([cell(taskA, 0, 3 * H)])).toMatchObject({ ok: true, action: "unchanged" });
    });

    it("several logs: the newest changes by the difference", async () => {
      await insertLog(taskA, 0, 1 * H, userId, 9);
      await insertLog(taskA, 0, 2 * H, userId, 14); // newest
      // 3h now; 5h wanted: +2h on the newest -> 4h.
      expect(await only([cell(taskA, 0, 5 * H)])).toMatchObject({ ok: true, action: "updated", seconds: 5 * H });
      expect((await logsOn(taskA, 0)).map(l => l.seconds)).toEqual([1 * H, 4 * H]);
      // 5h now; 3h30 wanted: -1h30 on the newest -> 2h30.
      await only([cell(taskA, 0, 3 * H + 30 * MIN)]);
      expect((await logsOn(taskA, 0)).map(l => l.seconds)).toEqual([1 * H, 2 * H + 30 * MIN]);
    });

    it("several logs: if the newest would end at 0 or less, 422 CELL_HAS_MULTIPLE_ENTRIES and nothing changes", async () => {
      await insertLog(taskA, 0, 1 * H, userId, 9);
      await insertLog(taskA, 0, 2 * H, userId, 14);
      // 3h now; 2h wanted: newest 2h - 1h = 1h (fine). 1h wanted: newest 2h - 2h = 0 -> refused.
      expect(await only([cell(taskA, 0, 1 * H)])).toMatchObject({
        ok: false, status: 422, code: "CELL_HAS_MULTIPLE_ENTRIES", message: "This day has several entries. Edit them individually.",
      });
      expect((await logsOn(taskA, 0)).map(l => l.seconds)).toEqual([1 * H, 2 * H]);
    });

    it("cleared: deletes every log of that task on that day, and only those", async () => {
      await insertLog(taskA, 0, 1 * H, userId, 9);
      await insertLog(taskA, 0, 2 * H, userId, 14);
      await insertLog(taskA2, 0, 1 * H); // another task, same day
      await insertLog(taskA, 1, 1 * H); // same task, another day
      await insertLog(taskA, 0, 1 * H, otherUserId); // another person
      expect(await only([cell(taskA, 0, 0)])).toMatchObject({ ok: true, action: "deleted", seconds: 0 });
      expect(await logsOn(taskA, 0)).toEqual([]);
      expect(await logsOn(taskA2, 0)).toHaveLength(1);
      expect(await logsOn(taskA, 1)).toHaveLength(1);
      expect(await logsOn(taskA, 0, otherUserId)).toHaveLength(1);
    });

    it("clearing an empty cell is a no-op", async () => {
      expect(await only([cell(taskA, 2, 0)])).toMatchObject({ ok: true, action: "unchanged" });
    });
  });

  describe("teams and access", () => {
    it("a cell on a task in team A and one in team B both save; users.active_team is unchanged", async () => {
      const before = await activeTeam();
      const outcome = await save([cell(taskA, 0, 1 * H), cell(taskB, 0, 2 * H)]);
      expect(outcome.results.map(r => [r.ok, r.action])).toEqual([[true, "created"], [true, "created"]]);
      expect(outcome.changed.map(c => c.teamId).sort()).toEqual([teamA, teamB].sort());
      expect(await logsOn(taskB, 0)).toHaveLength(1);
      expect(await activeTeam()).toBe(before);
      expect(before).toBe(teamA);
    });

    it("saves still work while a manual team switch is in force", async () => {
      await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS manual_team_switch_until TIMESTAMPTZ");
      await pool.query("UPDATE users SET manual_team_switch_until = now() + INTERVAL '15 seconds' WHERE id = $1", [userId]);
      const outcome = await save([cell(taskB, 0, 1 * H)]);
      expect(outcome.results[0]).toMatchObject({ ok: true });
      expect(await activeTeam()).toBe(teamA);
    });

    it("a task in a team the person does not belong to is a per-cell 403 and the other cells still save", async () => {
      const outcome = await save([cell(taskA, 0, 1 * H), cell(taskC, 0, 1 * H)]);
      expect(outcome.results[0]).toMatchObject({ ok: true });
      expect(outcome.results[1]).toMatchObject({ ok: false, status: 403 });
      expect(await logsOn(taskC, 0)).toEqual([]);
      expect(await logsOn(taskA, 0)).toHaveLength(1);
    });

    it("a task of another organization is refused", async () => {
      const otherOrg = await id("INSERT INTO organizations (user_id) VALUES ($1) RETURNING id", [otherUserId]);
      const otherTeam = await id("INSERT INTO teams (name, organization_id) VALUES ('X', $1) RETURNING id", [otherOrg]);
      const role = await id("SELECT id FROM roles LIMIT 1");
      await pool.query("INSERT INTO team_members (user_id, team_id, role_id) VALUES ($1, $2, $3)", [userId, otherTeam, role]);
      const project = await id("INSERT INTO projects (name, color_code, team_id) VALUES ('X', '#000', $1) RETURNING id", [otherTeam]);
      const task = await id("INSERT INTO tasks (name, project_id) VALUES ('X1', $1) RETURNING id", [project]);
      expect((await only([cell(task, 0, H)]))).toMatchObject({ ok: false, status: 403, code: "TASK_NOT_IN_ORGANIZATION" });
    });
  });

  describe("validation", () => {
    it.each([
      ["not a whole number of minutes", 90],
      ["negative", -60],
      ["more than a day", 86460],
      ["fractional", 60.5],
      ["not a number", "60"],
    ])("INVALID_DURATION for %s", async (_name, seconds) => {
      expect(await only([{ taskId: taskA, date: day(0), seconds }])).toMatchObject({ ok: false, status: 422, code: "INVALID_DURATION" });
      expect(await logsOn(taskA, 0)).toEqual([]);
    });

    it("exactly 24 hours (86400) is a valid duration", async () => {
      expect(await only([cell(taskA, 0, 86400)])).toMatchObject({ ok: true, action: "created" });
    });

    it("refuses a day outside the week, a bad date and a bad task id per cell", async () => {
      const outcome = await save([cell(taskA, 7, H), { taskId: taskA, date: "nope", seconds: H }, { taskId: "x", date: day(0), seconds: H }]);
      expect(outcome.results.map(r => r.code)).toEqual(["DATE_NOT_IN_WEEK", "INVALID_DATE", "INVALID_TASK"]);
    });

    it("request-level errors: empty list, too many cells, week outside the window", async () => {
      const code = async (run: Promise<unknown>) => ((await run.catch((e: unknown) => e)) as TimesheetApiError).code;
      expect(await code(save([]))).toBe("INVALID_CELLS");
      expect(await code(save(undefined))).toBe("INVALID_CELLS");
      expect(await code(save(Array.from({ length: 201 }, () => cell(taskA, 0, H))))).toBe("TOO_MANY_CELLS");
      expect(await code(saveCells(session(), weekAt(-9), [cell(taskA, 0, H)]))).toBe("WEEK_OUT_OF_RANGE");
    });

    it("feature off: 404 TIMESHEETS_NOT_ENABLED and no rows", async () => {
      await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
      const err = (await save([cell(taskA, 0, H)]).catch((e: unknown) => e)) as TimesheetApiError;
      expect(err).toMatchObject({ status: 404, code: "TIMESHEETS_NOT_ENABLED" });
      expect((await pool.query("SELECT 1 FROM timesheets")).rowCount).toBe(0);
      expect(await logsOn(taskA, 0)).toEqual([]);
    });
  });

  describe("the time-log checks come back on the right cell", () => {
    it("project-date and backdate refusals are 400 on that cell only", async () => {
      mockProjectDateViolation.mockImplementation(async (input: { taskId: string }) => (input.taskId === taskA2 ? "Before the project start" : null));
      mockBackdateViolation.mockImplementation(async (start: string) => (start.startsWith(day(1)) ? "Too far back" : null));
      const outcome = await save([cell(taskA, 0, H), cell(taskA2, 0, H), cell(taskA, 1, H)]);
      expect(outcome.results.map(r => [r.ok, r.status, r.message])).toEqual([
        [true, 200, undefined],
        [false, 400, "Before the project start"],
        [false, 400, "Too far back"],
      ]);
    });

    it("the daily limit refuses that cell (400 DAILY_TIME_LIMIT_EXCEEDED) and leaves an earlier saved cell and the old value alone", async () => {
      await insertLog(taskA, 2, 1 * H);
      mockDailyLimit.mockImplementation(async (_c: unknown, _t: unknown, _u: unknown, additions: Array<{ start: string }>) =>
        additions[0].start.startsWith(day(2)) || additions[0].start.startsWith(day(1))
          ? { allowed: false, remainingSeconds: 1800, exceededDay: day(2) }
          : { allowed: true });
      const outcome = await save([cell(taskA, 0, H), cell(taskA, 1, H), cell(taskA, 2, 9 * H)]);
      expect(outcome.results[0]).toMatchObject({ ok: true });
      expect(outcome.results[1]).toMatchObject({ ok: false, status: 400, code: "DAILY_TIME_LIMIT_EXCEEDED" });
      expect(outcome.results[2]).toMatchObject({ ok: false, status: 400, code: "DAILY_TIME_LIMIT_EXCEEDED" });
      expect(await logsOn(taskA, 0)).toHaveLength(1); // saved before
      expect(await logsOn(taskA, 1)).toEqual([]); // refused, nothing left behind
      expect((await logsOn(taskA, 2)).map(l => l.seconds)).toEqual([1 * H]); // old value kept
    });
  });

  describe("the week lock", () => {
    it("a Submitted week returns TIMESHEET_LOCKED for every cell and writes nothing", async () => {
      await setStatus("submitted");
      const outcome = await save([cell(taskA, 0, H), cell(taskB, 1, H), cell(taskA, 2, 0)]);
      expect(outcome.results.map(r => [r.ok, r.status, r.code])).toEqual([
        [false, 409, "TIMESHEET_LOCKED"], [false, 409, "TIMESHEET_LOCKED"], [true, 200, undefined],
      ]); // clearing an empty cell changes nothing, so it never reaches the guard
      expect(await logsOn(taskA, 0)).toEqual([]);
      expect(await logsOn(taskB, 1)).toEqual([]);
    });

    it("deleting and editing in a Submitted week are refused too", async () => {
      await insertLog(taskA, 0, 2 * H);
      await setStatus("submitted");
      const outcome = await save([cell(taskA, 0, 0)]);
      expect(outcome.results[0]).toMatchObject({ ok: false, status: 409, code: "TIMESHEET_LOCKED" });
      expect((await save([cell(taskA, 0, 3 * H)])).results[0]).toMatchObject({ ok: false, status: 409, code: "TIMESHEET_LOCKED" });
      expect(await logsOn(taskA, 0)).toHaveLength(1);
      expect((await logsOn(taskA, 0))[0].seconds).toBe(2 * H);
    });

    it("an Approved week is locked while lock_approved is on, editable when it is off; Open and Rejected save", async () => {
      await setStatus("approved");
      expect((await only([cell(taskA, 0, H)])).code).toBe("TIMESHEET_LOCKED");
      await pool.query("UPDATE timesheet_settings SET lock_approved = FALSE");
      expect(await only([cell(taskA, 0, H)])).toMatchObject({ ok: true });
      await pool.query("UPDATE timesheet_settings SET lock_approved = TRUE");
      await setStatus("rejected");
      expect(await only([cell(taskA, 1, H)])).toMatchObject({ ok: true });
      await setStatus("open");
      expect(await only([cell(taskA, 2, H)])).toMatchObject({ ok: true });
    });
  });

  describe("saving racing a submit", () => {
    it("20 races: the stored total equals the logs in the week, whichever won", async () => {
      for (let i = 0; i < 20; i++) {
        await pool.query("TRUNCATE task_work_log, timesheets CASCADE");
        await insertLog(taskA, 0, 8 * H);
        await save([cell(taskA, 1, 0)]); // opens the week's row
        const [submitted, saved] = await Promise.all([
          submitWeek(session(), WEEK).then(() => "submitted", () => "failed"),
          save([cell(taskA, 1, 2 * H)]).then(r => r.results[0].status),
        ]);
        expect(submitted).toBe("submitted");
        const stored = Number((await pool.query("SELECT reported_seconds FROM timesheets WHERE user_id = $1", [userId])).rows[0].reported_seconds);
        const actual = Number((await pool.query("SELECT COALESCE(SUM(time_spent), 0) AS s FROM task_work_log WHERE user_id = $1", [userId])).rows[0].s);
        expect(stored).toBe(actual);
        expect(saved === 200 ? 10 * H : saved === 409 ? 8 * H : -1).toBe(actual);
      }
    });
  });
});
