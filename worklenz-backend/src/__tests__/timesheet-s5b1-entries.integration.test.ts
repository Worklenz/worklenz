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
import { createEntry, deleteEntry, updateEntry } from "../services/timesheets/entries.service";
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

integration("timesheet S5b.1 entry endpoints (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s5b1_${randomUUID().replace(/-/g, "")}`;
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
  const at = (n: number, time: string) => `${day(n)}T${time}:00.000Z`;

  const insertLog = (task: string, n: number, seconds: number, user = userId, time = "10:00") =>
    id("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4) RETURNING id", [
      task, user, seconds, at(n, time),
    ]);
  const allLogs = async () =>
    (await pool.query("SELECT id, task_id, user_id, time_spent::int AS seconds, description, created_at FROM task_work_log ORDER BY created_at")).rows.map(
      r => ({ ...r, created_at: new Date(r.created_at as string).toISOString() })
    );
  const activeTeam = async () => (await pool.query("SELECT active_team FROM users WHERE id = $1", [userId])).rows[0].active_team as string;
  const setStatus = (status: string, week = WEEK) =>
    pool.query(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status)
       VALUES ($1, $2, $3::date, 'UTC', $3::date::timestamp AT TIME ZONE 'UTC', ($3::date + 7)::timestamp AT TIME ZONE 'UTC', $4)
       ON CONFLICT (user_id, organization_id, week_start) DO UPDATE SET status = EXCLUDED.status`,
      [userId, orgId, week, status]
    );
  const refusal = async (run: Promise<unknown>) => {
    const error = (await run.then(() => new Error("expected a refusal"), (e: unknown) => e)) as TimesheetApiError;
    if (!(error instanceof TimesheetApiError)) throw error;
    return { status: error.status, code: error.code, message: error.message };
  };
  const setTimezone = async (name: string) => {
    const zone = await id("INSERT INTO timezones (name) VALUES ($1) RETURNING id", [name]);
    await pool.query("UPDATE users SET timezone_id = $1 WHERE id = $2", [zone, userId]);
  };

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
      CREATE TABLE tasks (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, billable BOOLEAN DEFAULT TRUE, project_id UUID, parent_task_id UUID, archived BOOLEAN NOT NULL DEFAULT FALSE);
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
    await pool.query("UPDATE users SET active_team = $1, timezone_id = NULL WHERE id = $2", [teamA, userId]);
    mockProjectDateViolation.mockReset().mockResolvedValue(null);
    mockBackdateViolation.mockReset().mockResolvedValue(null);
    mockDailyLimit.mockReset().mockResolvedValue({ allowed: true });
  });

  describe("a task in another team", () => {
    it("add, edit and delete succeed and users.active_team is unchanged", async () => {
      const added = await createEntry(session(), { taskId: taskB, start: at(0, "09:00"), end: at(0, "11:00"), description: "Build" });
      expect(added.changed).toEqual([{ teamId: teamB, taskId: taskB }]);
      expect(await allLogs()).toMatchObject([{ task_id: taskB, user_id: userId, seconds: 2 * H, description: "Build", created_at: at(0, "09:00") }]);

      await updateEntry(session(), added.ids[0], { start: at(1, "10:00"), seconds: 3 * H, description: "Test" });
      expect(await allLogs()).toMatchObject([{ id: added.ids[0], seconds: 3 * H, description: "Test", created_at: at(1, "10:00") }]);

      await deleteEntry(session(), added.ids[0]);
      expect(await allLogs()).toEqual([]);
      expect(await activeTeam()).toBe(teamA);
    });

    it("a task in a team the person is not in is 403 and writes nothing", async () => {
      expect(await refusal(createEntry(session(), { taskId: taskC, start: at(0, "09:00"), seconds: H }))).toMatchObject({ status: 403 });
      expect(await allLogs()).toEqual([]);
    });
  });

  describe("fields", () => {
    it("a field left out keeps its value", async () => {
      const added = await createEntry(session(), { taskId: taskA, start: at(0, "09:00"), seconds: H, description: "Keep" });
      await updateEntry(session(), added.ids[0], { seconds: 2 * H });
      expect(await allLogs()).toMatchObject([{ seconds: 2 * H, description: "Keep", created_at: at(0, "09:00") }]);
      await updateEntry(session(), added.ids[0], { description: "" });
      expect(await allLogs()).toMatchObject([{ seconds: 2 * H, description: null, created_at: at(0, "09:00") }]);
      await updateEntry(session(), added.ids[0], { taskId: taskA2 });
      expect(await allLogs()).toMatchObject([{ task_id: taskA2, seconds: 2 * H, created_at: at(0, "09:00") }]);
    });

    it("times without an offset are the member's local time", async () => {
      await setTimezone("Asia/Colombo");
      await createEntry(session(), { taskId: taskA, start: `${day(1)}T01:00`, end: `${day(1)}T02:30` });
      expect(await allLogs()).toMatchObject([{ seconds: H + 30 * MIN, created_at: `${day(0)}T19:30:00.000Z` }]);
    });

    it("a range across local midnight is stored as one entry per day, on create and on edit", async () => {
      const added = await createEntry(session(), { taskId: taskA, start: at(0, "22:00"), end: at(1, "01:30") });
      expect(added.ids).toHaveLength(2);
      expect((await allLogs()).map(l => [l.created_at, l.seconds])).toEqual([[at(0, "22:00"), 2 * H], [at(1, "00:00"), H + 30 * MIN]]);
      await pool.query("TRUNCATE task_work_log");
      const single = await createEntry(session(), { taskId: taskA, start: at(2, "09:00"), seconds: H });
      const edited = await updateEntry(session(), single.ids[0], { start: at(2, "23:00"), end: at(3, "00:30") });
      expect(edited.ids).toHaveLength(2);
      expect((await allLogs()).map(l => [l.created_at, l.seconds])).toEqual([[at(2, "23:00"), H], [at(3, "00:00"), 30 * MIN]]);
    });

    it.each([
      ["an end before the start", { start: "T10:00", end: "T09:00" }, "INVALID_DURATION"],
      ["zero seconds", { start: "T10:00", seconds: 0 }, "INVALID_DURATION"],
      ["more than a day", { start: "T10:00", seconds: 86401 }, "INVALID_DURATION"],
      ["no end or seconds", { start: "T10:00" }, "INVALID_DURATION"],
      ["a date without a time", { start: "", seconds: 60 }, "INVALID_DATE"],
    ])("422 for %s", async (_name, fields: Record<string, unknown>, code) => {
      const input = { ...fields, taskId: taskA, start: `${day(0)}${fields.start}`, end: fields.end ? `${day(0)}${fields.end}` : undefined };
      expect(await refusal(createEntry(session(), input))).toMatchObject({ status: 422, code });
      expect(await allLogs()).toEqual([]);
    });
  });

  describe("own entries only", () => {
    it("someone else's entry is 403 for edit and delete and stays as it was", async () => {
      const theirs = await insertLog(taskA, 0, H, otherUserId);
      expect(await refusal(updateEntry(session(), theirs, { seconds: 2 * H }))).toMatchObject({ status: 403, code: "NOT_YOUR_ENTRY" });
      expect(await refusal(deleteEntry(session(), theirs))).toMatchObject({ status: 403, code: "NOT_YOUR_ENTRY" });
      expect(await allLogs()).toMatchObject([{ id: theirs, seconds: H }]);
    });

    it("an unknown id is 404", async () => {
      expect(await refusal(deleteEntry(session(), randomUUID()))).toMatchObject({ status: 404 });
      expect(await refusal(updateEntry(session(), "nope", { seconds: H }))).toMatchObject({ status: 404 });
    });

    it("feature off: 404 TIMESHEETS_NOT_ENABLED", async () => {
      await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
      expect(await refusal(createEntry(session(), { taskId: taskA, start: at(0, "09:00"), seconds: H }))).toMatchObject({ code: "TIMESHEETS_NOT_ENABLED" });
    });
  });

  describe("the week lock", () => {
    const locked = { status: 409, code: "TIMESHEET_LOCKED" };

    it("add, edit and delete in a Submitted week are 409 TIMESHEET_LOCKED", async () => {
      const mine = await insertLog(taskA, 0, H);
      await setStatus("submitted");
      expect(await refusal(createEntry(session(), { taskId: taskA, start: at(1, "09:00"), seconds: H }))).toMatchObject(locked);
      expect(await refusal(updateEntry(session(), mine, { seconds: 2 * H }))).toMatchObject(locked);
      expect(await refusal(deleteEntry(session(), mine))).toMatchObject(locked);
      expect(await allLogs()).toMatchObject([{ id: mine, seconds: H }]);
    });

    it("a move into a locked week is 409, and so is a move out of one", async () => {
      const mine = await insertLog(taskA, 0, H);
      await setStatus("submitted", weekAt(-2));
      expect(await refusal(updateEntry(session(), mine, { start: `${addDays(weekAt(-2), 1)}T09:00` }))).toMatchObject(locked);
      expect(await allLogs()).toMatchObject([{ created_at: at(0, "10:00") }]);
      await setStatus("open", weekAt(-2));
      await setStatus("submitted");
      expect(await refusal(updateEntry(session(), mine, { start: `${addDays(weekAt(-2), 1)}T09:00` }))).toMatchObject(locked);
    });

    it("an overnight range whose second day is in a locked week writes neither part", async () => {
      await setStatus("submitted", weekAt(0));
      expect(await refusal(createEntry(session(), { taskId: taskA, start: at(6, "23:00"), seconds: 2 * H }))).toMatchObject(locked);
      expect(await allLogs()).toEqual([]);
      const mine = await insertLog(taskA, 6, H);
      expect(await refusal(updateEntry(session(), mine, { start: at(6, "23:00"), seconds: 2 * H }))).toMatchObject(locked);
      expect(await allLogs()).toMatchObject([{ id: mine, seconds: H, created_at: at(6, "10:00") }]);
    });
  });

  describe("the time-log checks", () => {
    it("the daily limit refuses add and edit with today's message", async () => {
      const mine = await insertLog(taskA, 0, H);
      mockDailyLimit.mockResolvedValue({ allowed: false, remainingSeconds: 1800, exceededDay: day(0) });
      const expected = {
        status: 400,
        code: "DAILY_TIME_LIMIT_EXCEEDED",
        message: `Daily time limit of 24 hours exceeded for ${day(0)}. You have 0h 30m remaining.`,
      };
      expect(await refusal(createEntry(session(), { taskId: taskA, start: at(0, "12:00"), seconds: H }))).toEqual(expected);
      expect(await refusal(updateEntry(session(), mine, { seconds: 2 * H }))).toEqual(expected);
      expect(await allLogs()).toMatchObject([{ id: mine, seconds: H }]);
    });

    it("project-date and backdate refusals are 400 with their message", async () => {
      mockBackdateViolation.mockResolvedValue("Too far back");
      expect(await refusal(createEntry(session(), { taskId: taskA, start: at(0, "09:00"), seconds: H }))).toMatchObject({
        status: 400,
        message: "Too far back",
      });
      mockProjectDateViolation.mockResolvedValue("Before the project start");
      const mine = await insertLog(taskA, 0, H);
      expect(await refusal(updateEntry(session(), mine, { seconds: 2 * H }))).toMatchObject({ status: 400, message: "Before the project start" });
      expect(await allLogs()).toHaveLength(1);
    });
  });
});
