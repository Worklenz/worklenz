jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import { randomUUID } from "crypto";
import path from "path";
import { Pool } from "pg";
import {
  assertWeekEditable,
  createWeekGuard,
  hasRunningTimerInWeek,
  recordLogsDeleted,
  TimesheetLockedError,
} from "../services/timesheets/write-guard.service";

interface Migration {
  up(pgm: { sql(statement: string): void }): void;
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration: Migration = require(path.join(__dirname, "../../database/pg-migrations/1796700004000_timesheet_approvals_schema"));

// Must point to a disposable database. Application DB_* credentials are never used.
const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

integration("timesheet S3 write guard (database)", () => {
  jest.setTimeout(60000);
  const schema = `ts_s3_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let teamId: string;
  let userId: string;
  let projectId: string;
  let taskId: string;
  let subtaskId: string;

  const id = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0].id as string;
  const log = (task: string, at: string, hours: number) =>
    pool.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [task, userId, hours * H, at]);
  // Saturday 2026-03-21 .. Friday 2026-03-27 in UTC
  const insertWeek = (weekStart: string, status: string) =>
    id(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status)
       VALUES ($1, $2, $3::date, 'UTC', $3::timestamptz, $3::timestamptz + INTERVAL '7 days', $4) RETURNING id`,
      [userId, orgId, weekStart, status]
    );

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL });
    await admin.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL, options: `-c search_path=${schema},public`, max: 10 });
    await pool.query(`
      CREATE TABLE organizations (id UUID PRIMARY KEY DEFAULT uuid_generate_v4());
      CREATE TABLE timezones (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT NOT NULL);
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), timezone_id UUID);
      CREATE TABLE teams (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), organization_id UUID REFERENCES organizations(id));
      CREATE TABLE team_members (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID, team_id UUID, is_guest BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN DEFAULT TRUE);
      CREATE TABLE projects (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), team_id UUID);
      CREATE TABLE tasks (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), project_id UUID, parent_task_id UUID);
      CREATE TABLE task_work_log (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), time_spent NUMERIC NOT NULL DEFAULT 0,
        task_id UUID NOT NULL, user_id UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE task_timers (task_id UUID NOT NULL, user_id UUID NOT NULL, start_time TIMESTAMPTZ NOT NULL, PRIMARY KEY (task_id, user_id));
      CREATE TABLE notification_settings (user_id UUID NOT NULL, team_id UUID NOT NULL, PRIMARY KEY (user_id, team_id));
    `);
    const statements: string[] = [];
    migration.up({ sql: s => { statements.push(s); } });
    for (const sql of statements) await pool.query(sql);

    orgId = await id("INSERT INTO organizations DEFAULT VALUES RETURNING id");
    teamId = await id("INSERT INTO teams (organization_id) VALUES ($1) RETURNING id", [orgId]);
    userId = await id("INSERT INTO users DEFAULT VALUES RETURNING id");
    await pool.query("INSERT INTO team_members (user_id, team_id) VALUES ($1, $2)", [userId, teamId]);
    projectId = await id("INSERT INTO projects (team_id) VALUES ($1) RETURNING id", [teamId]);
    taskId = await id("INSERT INTO tasks (project_id) VALUES ($1) RETURNING id", [projectId]);
    subtaskId = await id("INSERT INTO tasks (project_id, parent_task_id) VALUES ($1, $2) RETURNING id", [projectId, taskId]);
  });

  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE task_work_log, task_timers, timesheets, timesheet_events, timesheet_settings, timesheet_member_settings");
    await pool.query("INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 6)", [orgId]);
  });

  it("a submitted week is locked, an open week is not, and checking never creates a row", async () => {
    await insertWeek("2026-03-21", "submitted");
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).rejects.toMatchObject({
      code: "TIMESHEET_LOCKED", weekStart: "2026-03-21", timesheetStatus: "submitted",
    });
    await expect(assertWeekEditable(userId, orgId, "2026-04-02T10:00:00Z", pool)).resolves.toBeUndefined();
    const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM timesheets");
    expect(rows[0].n).toBe(1);
  });

  it("approved is locked only while lock_approved is on; rejected and open are editable", async () => {
    await insertWeek("2026-03-21", "approved");
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).rejects.toBeInstanceOf(TimesheetLockedError);
    await pool.query("UPDATE timesheet_settings SET lock_approved = FALSE");
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).resolves.toBeUndefined();
    await pool.query("UPDATE timesheets SET status = 'rejected'");
    await pool.query("UPDATE timesheet_settings SET lock_approved = TRUE");
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).resolves.toBeUndefined();
  });

  it("feature off: no settings row and enabled = false both allow the write", async () => {
    await insertWeek("2026-03-21", "submitted");
    await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).resolves.toBeUndefined();
    expect((await createWeekGuard(pool, teamId)).active).toBe(false);
    await pool.query("DELETE FROM timesheet_settings");
    expect((await createWeekGuard(pool, teamId)).active).toBe(false);
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).resolves.toBeUndefined();
  });

  it("an exempt member is never locked", async () => {
    await insertWeek("2026-03-21", "submitted");
    await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, userId]);
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).resolves.toBeUndefined();
  });

  it("a write holding the guard's FOR SHARE makes a submit (FOR UPDATE) of the same OPEN week wait until the write commits", async () => {
    await insertWeek("2026-03-21", "open");

    // The write: the guard reads inside the write transaction and lets it through (the week is open).
    const writer = await pool.connect();
    const submitter = await pool.connect();
    try {
      await writer.query("BEGIN");
      await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", writer)).resolves.toBeUndefined();

      await submitter.query("BEGIN");
      let submitterGotLock = false;
      const waiting = submitter
        .query("SELECT id FROM timesheets WHERE user_id = $1 AND week_start = '2026-03-21' FOR UPDATE", [userId])
        .then(() => { submitterGotLock = true; });
      await sleep(400);
      expect(submitterGotLock).toBe(false); // still waiting for the write

      await writer.query("COMMIT");
      await waiting;
      expect(submitterGotLock).toBe(true);
      await submitter.query("COMMIT");
    } finally {
      writer.release();
      submitter.release();
    }
  });

  it("once the submit has the row, a write that checks afterwards is refused", async () => {
    await insertWeek("2026-03-21", "open");
    await pool.query("UPDATE timesheets SET status = 'submitted'");
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).rejects.toBeInstanceOf(TimesheetLockedError);
  });

  it("hasRunningTimerInWeek: true only for a timer started inside the week, in this org", async () => {
    await pool.query("INSERT INTO task_timers (task_id, user_id, start_time) VALUES ($1, $2, '2026-03-27T22:00:00Z')", [taskId, userId]);
    expect(await hasRunningTimerInWeek(userId, orgId, "2026-03-21", pool)).toBe(true);
    expect(await hasRunningTimerInWeek(userId, orgId, "2026-03-28", pool)).toBe(false);
    expect(await hasRunningTimerInWeek(userId, randomUUID(), "2026-03-21", pool)).toBe(false);
  });

  describe("cascade deletes write a logs_deleted event instead of blocking", () => {
    it("a task with logs (and a subtask's logs) in an approved week: event with counts, open week ignored", async () => {
      const approved = await insertWeek("2026-03-21", "approved");
      const open = await insertWeek("2026-03-28", "open");
      await log(taskId, "2026-03-23T10:00:00Z", 2);
      await log(subtaskId, "2026-03-24T10:00:00Z", 1);
      await log(taskId, "2026-03-30T10:00:00Z", 5); // open week: no event

      const written = await recordLogsDeleted(
        pool,
        `twl.task_id IN (WITH RECURSIVE doomed_tasks AS (
           SELECT id FROM tasks WHERE id = ANY($1::uuid[])
           UNION ALL SELECT c.id FROM tasks c JOIN doomed_tasks d ON c.parent_task_id = d.id
         ) SELECT id FROM doomed_tasks)`,
        [[taskId]],
        userId
      );
      expect(written).toBe(1);
      const { rows } = await pool.query("SELECT timesheet_id, action, actor_id, comment FROM timesheet_events");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ timesheet_id: approved, action: "logs_deleted", actor_id: userId });
      expect(rows[0].comment).toContain("2 time log(s)");
      expect(rows[0].comment).toContain(`${3 * H} seconds`);
      expect((await pool.query("SELECT 1 FROM timesheet_events WHERE timesheet_id = $1", [open])).rowCount).toBe(0);

      // the delete itself is not blocked
      await pool.query("DELETE FROM task_work_log WHERE task_id IN ($1, $2)", [taskId, subtaskId]);
    });

    it("a project delete records the same event", async () => {
      await insertWeek("2026-03-21", "submitted");
      await log(taskId, "2026-03-23T10:00:00Z", 4);
      expect(await recordLogsDeleted(pool, "p.id = $1", [projectId], userId)).toBe(1);
      const { rows } = await pool.query("SELECT comment FROM timesheet_events WHERE action = 'logs_deleted'");
      expect(rows[0].comment).toContain("1 time log(s)");
    });

    it("no event when nothing is in a submitted or approved week", async () => {
      await insertWeek("2026-03-21", "open");
      await log(taskId, "2026-03-23T10:00:00Z", 4);
      expect(await recordLogsDeleted(pool, "p.id = $1", [projectId], userId)).toBe(0);
    });
  });
});
