jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import { randomUUID } from "crypto";
import path from "path";
import { Pool } from "pg";
import {
  assertWeekEditable,
  createWeekGuard,
  findLogsToDelete,
  hasRunningTimerInWeek,
  recordLogsDeleted,
  TimesheetLockedError,
} from "../services/timesheets/write-guard.service";
import { getOrCreateTimesheet } from "../services/timesheets/week.service";
import { computeWeekBounds } from "../shared/timesheet-week";
import { addDays } from "../shared/task-hours";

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
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, timezone_id UUID);
      CREATE TABLE teams (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), organization_id UUID REFERENCES organizations(id));
      CREATE TABLE team_members (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID, team_id UUID, is_guest BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT '2000-01-01T00:00:00Z');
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

  it("a submitted week is locked and not changed by the check; a row-less week gets its open row", async () => {
    await insertWeek("2026-03-21", "submitted");
    await expect(assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool)).rejects.toMatchObject({
      code: "TIMESHEET_LOCKED", weekStart: "2026-03-21", timesheetStatus: "submitted",
    });
    await expect(assertWeekEditable(userId, orgId, "2026-04-02T10:00:00Z", pool)).resolves.toBeUndefined();
    const { rows } = await pool.query("SELECT week_start::text AS week_start, status FROM timesheets ORDER BY week_start");
    expect(rows).toEqual([
      { week_start: "2026-03-21", status: "submitted" },
      { week_start: "2026-03-28", status: "open" }, // created by the check, in the week of 2 April
    ]);
  });

  it("says whose week it is, and whether it is still inside the back window", async () => {
    await pool.query("UPDATE users SET name = 'Mia Member' WHERE id = $1", [userId]);
    const refusal = async (at: Date) => assertWeekEditable(userId, orgId, at, pool).then(() => null, (e: TimesheetLockedError) => e.toBody());
    const weeksAgo = async (weeks: number) => {
      const at = new Date(Date.now() - weeks * 7 * 24 * H * 1000);
      await assertWeekEditable(userId, orgId, at, pool); // creates the open row
      await pool.query("UPDATE timesheets SET status = 'submitted'");
      const body = await refusal(at);
      await pool.query("DELETE FROM timesheets");
      return body;
    };
    expect(await weeksAgo(1)).toMatchObject({ ownerId: userId, ownerName: "Mia Member", openable: true });
    expect(await weeksAgo(8)).toMatchObject({ openable: false }); // the default window is 3 weeks back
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

  describe("a week with no timesheet row yet (the row-less race)", () => {
    const rowCount = async () => (await pool.query("SELECT COUNT(*)::int AS n FROM timesheets")).rows[0].n as number;
    const logCount = async (from: string, to: string) =>
      (await pool.query("SELECT COUNT(*)::int AS n FROM task_work_log WHERE created_at >= $1 AND created_at < $2", [from, to])).rows[0].n as number;

    it("the guard creates the open row (UTC, Saturday start), twice in a row without a duplicate", async () => {
      await assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool);
      await assertWeekEditable(userId, orgId, "2026-03-25T10:00:00Z", pool);
      const { rows } = await pool.query("SELECT week_start::text AS week_start, status, timezone, period_start FROM timesheets");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ week_start: "2026-03-21", status: "open", timezone: "UTC" });
      expect(new Date(rows[0].period_start).toISOString()).toBe("2026-03-21T00:00:00.000Z");
    });

    it("creates nothing for an exempt member, a guest, a week before approvals were enabled, or when approvals are off", async () => {
      await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, userId]);
      await assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool);
      await pool.query("DELETE FROM timesheet_member_settings");

      await pool.query("UPDATE team_members SET is_guest = TRUE");
      await assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool);
      await pool.query("UPDATE team_members SET is_guest = FALSE");

      await pool.query("UPDATE timesheet_settings SET approvals_enabled_at = '2026-04-01T00:00:00Z'");
      await assertWeekEditable(userId, orgId, "2026-03-24T10:00:00Z", pool); // week ended 28 March: before
      expect(await rowCount()).toBe(0);
      await assertWeekEditable(userId, orgId, "2026-03-30T10:00:00Z", pool); // the week containing the enable date
      expect(await rowCount()).toBe(1);

      await pool.query("TRUNCATE timesheets CASCADE");
      await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
      await assertWeekEditable(userId, orgId, "2026-03-30T10:00:00Z", pool);
      expect(await rowCount()).toBe(0);
    });

    /** A write: the guard, then the log, in one transaction. Resolves to "written" or "locked". */
    const write = async (at: string, hold?: { until: Promise<void>; reached: () => void }) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await assertWeekEditable(userId, orgId, at, c);
        await c.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [taskId, userId, 2 * H, at]);
        if (hold) {
          hold.reached();
          await hold.until;
        }
        await c.query("COMMIT");
        return "written" as const;
      } catch (error) {
        await c.query("ROLLBACK");
        if (error instanceof TimesheetLockedError) return "locked" as const;
        throw error;
      } finally {
        c.release();
      }
    };

    /** What S4's submit must do: get-or-create the row, lock it FOR UPDATE, THEN recompute the totals. */
    const beginSubmit = async (weekStart: string) => {
      const c = await pool.connect();
      await c.query("BEGIN");
      const bounds = computeWeekBounds(weekStart, "UTC");
      await getOrCreateTimesheet(c, userId, orgId, weekStart, "UTC", bounds.periodStart, bounds.periodEnd);
      const locked = await c.query(
        "SELECT id FROM timesheets WHERE user_id = $1 AND organization_id = $2 AND week_start = $3::date FOR UPDATE",
        [userId, orgId, weekStart]
      );
      return {
        async finish() {
          const total = await c.query(
            "SELECT COALESCE(SUM(time_spent), 0)::int AS s FROM task_work_log WHERE user_id = $1 AND created_at >= $2 AND created_at < $3",
            [userId, bounds.periodStart, bounds.periodEnd]
          );
          await c.query("UPDATE timesheets SET status = 'submitted', reported_seconds = $2 WHERE id = $1", [locked.rows[0].id, total.rows[0].s]);
          await c.query("COMMIT");
          c.release();
          return total.rows[0].s as number;
        },
      };
    };
    const reportedOf = async (weekStart: string) =>
      (await pool.query("SELECT status, reported_seconds FROM timesheets WHERE week_start = $1::date", [weekStart])).rows[0];

    it("a write in flight first: the submit waits for it and its totals include the log", async () => {
      let release!: () => void;
      let reached!: () => void;
      const until = new Promise<void>(resolve => { release = resolve; });
      const inFlight = new Promise<void>(resolve => { reached = resolve; });

      const writing = write("2026-03-24T10:00:00Z", { until, reached });
      await inFlight; // the log is inserted, uncommitted; the row was created in this transaction

      let submitted = false;
      const submitting = beginSubmit("2026-03-21").then(async submit => { const total = await submit.finish(); submitted = true; return total; });
      await sleep(500);
      expect(submitted).toBe(false); // waiting for the write

      release();
      expect(await writing).toBe("written");
      expect(await submitting).toBe(2 * H);
      expect(await reportedOf("2026-03-21")).toMatchObject({ status: "submitted", reported_seconds: 2 * H });
    });

    it("the submit first: the write waits and is refused with 409, and no log is stored", async () => {
      const submit = await beginSubmit("2026-03-21"); // row created and locked FOR UPDATE, not committed
      let settled = false;
      const writing = write("2026-03-24T10:00:00Z").then(outcome => { settled = true; return outcome; });
      await sleep(500);
      expect(settled).toBe(false); // the write is waiting on the submit's row

      expect(await submit.finish()).toBe(0);
      expect(await writing).toBe("locked");
      expect(await logCount("2026-03-21", "2026-03-28")).toBe(0);
      expect(await reportedOf("2026-03-21")).toMatchObject({ status: "submitted", reported_seconds: 0 });
    });

    it("never ends with a log in a submitted week that the snapshot does not count (25 races)", async () => {
      const outcomes: string[] = [];
      for (let i = 0; i < 25; i++) {
        const weekStart = addDays("2026-05-02", 7 * i); // Saturdays, one week per race
        const at = `${addDays(weekStart, 2)}T10:00:00Z`;
        const jitter = () => sleep(Math.floor(Math.random() * 6));
        const [outcome] = await Promise.all([
          jitter().then(() => write(at)),
          jitter().then(async () => (await beginSubmit(weekStart)).finish()),
        ]);
        outcomes.push(outcome);

        const bounds = computeWeekBounds(weekStart, "UTC");
        const stored = await logCount(bounds.periodStart.toISOString(), bounds.periodEnd.toISOString());
        const row = await reportedOf(weekStart);
        expect(row.status).toBe("submitted");
        // The snapshot counts exactly what is stored: either the log was committed first and counted, or it got 409.
        expect(row.reported_seconds).toBe(stored * 2 * H);
        expect(stored).toBe(outcome === "written" ? 1 : 0);
      }
      // Both orders are expected to occur; at minimum the invariant above held for every race.
      expect(outcomes).toHaveLength(25);
    });
  });

  describe("cascade deletes write a logs_deleted event instead of blocking", () => {
    const TASK_TREE = `twl.task_id IN (WITH RECURSIVE doomed_tasks AS (
           SELECT id FROM tasks WHERE id = ANY($1::uuid[])
           UNION ALL SELECT c.id FROM tasks c JOIN doomed_tasks d ON c.parent_task_id = d.id
         ) SELECT id FROM doomed_tasks)`;

    it("a task with logs (and a subtask's logs) in an approved week: counted before, event written after, open week ignored", async () => {
      const approved = await insertWeek("2026-03-21", "approved");
      const open = await insertWeek("2026-03-28", "open");
      await log(taskId, "2026-03-23T10:00:00Z", 2);
      await log(subtaskId, "2026-03-24T10:00:00Z", 1);
      await log(taskId, "2026-03-30T10:00:00Z", 5); // open week: no event

      const plan = await findLogsToDelete(pool, TASK_TREE, [[taskId]]);
      expect(plan).toEqual([{ timesheetId: approved, logs: 2, seconds: 3 * H }]);
      expect((await pool.query("SELECT 1 FROM timesheet_events")).rowCount).toBe(0); // counting writes nothing

      // the delete itself is not blocked
      await pool.query("DELETE FROM task_work_log WHERE task_id IN ($1, $2)", [taskId, subtaskId]);
      expect(await recordLogsDeleted(pool, plan, userId)).toBe(1);

      const { rows } = await pool.query("SELECT timesheet_id, action, actor_id, comment FROM timesheet_events");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ timesheet_id: approved, action: "logs_deleted", actor_id: userId });
      expect(rows[0].comment).toContain("2 time log(s)");
      expect(rows[0].comment).toContain(`${3 * H} seconds`);
      expect((await pool.query("SELECT 1 FROM timesheet_events WHERE timesheet_id = $1", [open])).rowCount).toBe(0);
    });

    it("a failed delete: the plan is never recorded, so no event exists", async () => {
      await insertWeek("2026-03-21", "submitted");
      await log(taskId, "2026-03-23T10:00:00Z", 4);
      const plan = await findLogsToDelete(pool, "p.id = $1", [projectId]);
      expect(plan).toHaveLength(1);
      // the controller only calls recordLogsDeleted after the delete resolves; here the delete fails
      await expect(pool.query("DELETE FROM no_such_table")).rejects.toThrow();
      expect((await pool.query("SELECT 1 FROM timesheet_events")).rowCount).toBe(0);
    });

    it("a project delete plan records the same event", async () => {
      await insertWeek("2026-03-21", "submitted");
      await log(taskId, "2026-03-23T10:00:00Z", 4);
      const plan = await findLogsToDelete(pool, "p.id = $1", [projectId]);
      expect(await recordLogsDeleted(pool, plan, userId)).toBe(1);
      const { rows } = await pool.query("SELECT comment FROM timesheet_events WHERE action = 'logs_deleted'");
      expect(rows[0].comment).toContain("1 time log(s)");
    });

    it("no plan when nothing is in a submitted or approved week", async () => {
      await insertWeek("2026-03-21", "open");
      await log(taskId, "2026-03-23T10:00:00Z", 4);
      expect(await findLogsToDelete(pool, "p.id = $1", [projectId])).toEqual([]);
    });
  });
});
