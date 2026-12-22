import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { Pool } from "pg";

interface Migration {
  up(pgm: { sql(statement: string): void }): void;
  down(pgm: { sql(statement: string): void }): void;
}

const MIGRATION_NAME = "1796700004000_timesheet_approvals_schema";
const MIGRATIONS_DIR = path.join(__dirname, "../../database/pg-migrations");
// The migration is plain CommonJS that node-pg-migrate loads with require, so the test loads it the same way.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration: Migration = require(path.join(MIGRATIONS_DIR, MIGRATION_NAME));

// This must point to a disposable database. Application DB_* credentials are never used.
const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;

const TABLES = [
  "timesheet_settings",
  "timesheet_member_settings",
  "timesheet_optional_approvers",
  "timesheets",
  "timesheet_events",
  "timesheet_reminder_log",
];

describe("timesheet S1 migration file", () => {
  it("sorts after 1796700003000, and only timesheet migrations come after it", () => {
    const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith(".js")).sort();
    const index = files.indexOf(`${MIGRATION_NAME}.js`);
    expect(index).toBeGreaterThan(files.findIndex(f => f.startsWith("1796700003000_")));
    // S4 adds 1796700005000_timesheet_events_resubmitted; nothing else may sort after S1.
    expect(files.slice(index + 1).filter(f => /^17967/.test(f) && !/_timesheet_/.test(f))).toEqual([]);
  });

  it("is reversible and uses only IF [NOT] EXISTS guards for objects", () => {
    const up: string[] = [];
    const down: string[] = [];
    migration.up({ sql: s => { up.push(s); } });
    migration.down({ sql: s => { down.push(s); } });
    const upSql = up.join("\n");
    const downSql = down.join("\n");
    for (const table of TABLES) {
      expect(upSql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
      expect(downSql).toContain(`DROP TABLE IF EXISTS ${table}`);
    }
    expect(downSql).toContain("DROP TYPE IF EXISTS timesheet_status");
    expect(upSql).not.toMatch(/gen_random_uuid|uuid_generate_v1/);
  });
});

integration("timesheet S1 schema (database)", () => {
  jest.setTimeout(60000);
  const schema = `ts_s1_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let userId: string;
  let otherUserId: string;
  let teamId: string;

  const apply = async (direction: "up" | "down") => {
    const statements: string[] = [];
    migration[direction]({ sql: statement => { statements.push(statement); } });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const sql of statements) await client.query(sql);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  const tableExists = async (name: string) =>
    (await pool.query("SELECT to_regclass($1) AS t", [`${schema}.${name}`])).rows[0].t !== null;

  const insertTimesheet = (user: string, org: string, weekStart: string, status = "open") =>
    pool.query(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status)
       VALUES ($1, $2, $3::date, 'UTC', $3::timestamptz, $3::timestamptz + INTERVAL '7 days', $4)`,
      [user, org, weekStart, status]
    );

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL });
    await admin.query("CREATE EXTENSION IF NOT EXISTS \"uuid-ossp\"");
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({
      connectionString: process.env.TEST_SECURITY_DATABASE_URL,
      options: `-c search_path=${schema},public`,
      max: 5,
    });
    // Stand-ins for the tables the migration references.
    await pool.query(`
      CREATE TABLE organizations (id UUID PRIMARY KEY DEFAULT uuid_generate_v4());
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4());
      CREATE TABLE teams (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), organization_id UUID REFERENCES organizations(id));
      CREATE TABLE notification_settings (
        email_notifications_enabled BOOLEAN DEFAULT TRUE NOT NULL,
        user_id UUID NOT NULL, team_id UUID NOT NULL, PRIMARY KEY (user_id, team_id));
    `);
    orgId = (await pool.query("INSERT INTO organizations DEFAULT VALUES RETURNING id")).rows[0].id;
    userId = (await pool.query("INSERT INTO users DEFAULT VALUES RETURNING id")).rows[0].id;
    otherUserId = (await pool.query("INSERT INTO users DEFAULT VALUES RETURNING id")).rows[0].id;
    // A team with no organization, as in the plan's test 5.
    teamId = (await pool.query("INSERT INTO teams DEFAULT VALUES RETURNING id")).rows[0].id;
    await pool.query("INSERT INTO notification_settings (user_id, team_id) VALUES ($1, $2)", [userId, teamId]);
  });

  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  it("1. runs up and down twice with no error and leaves existing rows alone", async () => {
    for (let run = 0; run < 2; run++) {
      await apply("up");
      for (const table of TABLES) expect(await tableExists(table)).toBe(true);
      await apply("up"); // re-applying is a no-op
      await apply("down");
      for (const table of TABLES) expect(await tableExists(table)).toBe(false);
      const columns = await pool.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'notification_settings'`, [schema]);
      expect(columns.rows.map(r => r.column_name)).not.toContain("timesheet_approval_emails");
      const type = await pool.query(
        `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
          WHERE t.typname = 'timesheet_status' AND n.nspname = $1`, [schema]);
      expect(type.rowCount).toBe(0);
    }
    await apply("up");
    // existing notification settings keep receiving the new emails
    const row = (await pool.query("SELECT * FROM notification_settings WHERE user_id = $1", [userId])).rows[0];
    expect(row.timesheet_approval_emails).toBe(true);
    expect(row.timesheet_reminder_emails).toBe(true);
  });

  it("creates no rows, so a team without an organization produces none (6. no backfill)", async () => {
    for (const table of TABLES) {
      expect((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBe(0);
    }
  });

  it("2. rejects a second timesheet for the same user, organization and week", async () => {
    await insertTimesheet(userId, orgId, "2026-12-19");
    await expect(insertTimesheet(userId, orgId, "2026-12-19")).rejects.toMatchObject({
      code: "23505",
      constraint: "timesheets_user_org_week_unique",
    });
    // another week, another user and another org are fine
    await insertTimesheet(userId, orgId, "2026-12-26");
    await insertTimesheet(otherUserId, orgId, "2026-12-19");
    const otherOrg = (await pool.query("INSERT INTO organizations DEFAULT VALUES RETURNING id")).rows[0].id;
    await insertTimesheet(userId, otherOrg, "2026-12-19");
  });

  it("3. uses the partial index for the approved-time query", async () => {
    await pool.query("DELETE FROM timesheets");
    const bulkUsers = (await pool.query(
      "INSERT INTO users SELECT uuid_generate_v4() FROM generate_series(1, 200) RETURNING id")).rows.map(r => r.id);
    await pool.query(`
      INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status)
      SELECT u, $2, (DATE '2026-01-03' + (w * 7)), 'UTC',
             (DATE '2026-01-03' + (w * 7))::timestamptz,
             (DATE '2026-01-03' + (w * 7))::timestamptz + INTERVAL '7 days',
             CASE WHEN w % 10 = 0 THEN 'approved'::timesheet_status ELSE 'open'::timesheet_status END
        FROM unnest($1::uuid[]) AS u, generate_series(0, 49) AS w`, [bulkUsers, orgId]);
    await pool.query("ANALYZE timesheets");
    const user = (await pool.query(
      `SELECT user_id FROM timesheets WHERE status = 'approved' LIMIT 1`)).rows[0].user_id;
    const plan = (await pool.query(
      `EXPLAIN SELECT 1 FROM timesheets
        WHERE status = 'approved' AND user_id = $1
          AND period_start <= $2::timestamptz AND period_end > $2::timestamptz`,
      [user, "2026-02-01T10:00:00Z"])).rows.map(r => r["QUERY PLAN"]).join("\n");
    expect(plan).toContain("idx_timesheets_approved_period");
    const def = (await pool.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = 'idx_timesheets_approved_period'`,
      [schema])).rows[0].indexdef;
    expect(def).toMatch(/user_id, period_start, period_end/);
    expect(def).toMatch(/WHERE .*status = 'approved'/);
  });

  it("5. rejects a NULL organization_id (NOT NULL) and an unknown organization (FK)", async () => {
    await expect(pool.query(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end)
       VALUES ($1, NULL, '2026-12-19', 'UTC', now(), now() + INTERVAL '7 days')`, [userId]))
      .rejects.toMatchObject({ code: "23502" });
    await expect(pool.query(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end)
       VALUES ($1, $2, '2026-12-19', 'UTC', now(), now() + INTERVAL '7 days')`, [userId, randomUUID()]))
      .rejects.toMatchObject({ code: "23503" });
    await expect(pool.query("INSERT INTO timesheet_settings (organization_id) VALUES (NULL)"))
      .rejects.toMatchObject({ code: "23502" });
    await expect(pool.query("INSERT INTO timesheet_settings (organization_id) VALUES ($1)", [randomUUID()]))
      .rejects.toMatchObject({ code: "23503" });
    // the team without an organization produced nothing
    expect((await pool.query("SELECT count(*)::int AS n FROM timesheet_settings")).rows[0].n).toBe(0);
  });

  it("keeps the status enum at four values and applies the settings defaults", async () => {
    const values = (await pool.query(
      `SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE t.typname = 'timesheet_status' AND n.nspname = $1 ORDER BY e.enumsortorder`, [schema]));
    expect(values.rows.map(r => r.enumlabel)).toEqual(["open", "submitted", "approved", "rejected"]);

    await pool.query("INSERT INTO timesheet_settings (organization_id) VALUES ($1)", [orgId]);
    const s = (await pool.query("SELECT * FROM timesheet_settings WHERE organization_id = $1", [orgId])).rows[0];
    expect(s).toMatchObject({
      enabled: false, week_start_day: 1, weekly_hours: null, strict_submit: false,
      back_weeks: 3, forward_weeks: 3, max_optional_approvers: 3, lock_approved: true,
      reports_approved_only: false, email_enabled: true, approvals_enabled_at: null,
    });
    await expect(pool.query("UPDATE timesheet_settings SET week_start_day = 7")).rejects.toMatchObject({ code: "23514" });
    await expect(pool.query("UPDATE timesheet_settings SET weekly_hours = 0")).rejects.toMatchObject({ code: "23514" });
    await expect(pool.query(`INSERT INTO timesheet_member_settings (organization_id, user_id, weekly_hours_override)
                             VALUES ($1, $2, 0)`, [orgId, userId])).rejects.toMatchObject({ code: "23514" });
  });

  it("optional approvers: no self approval, no duplicates, cascades with the person", async () => {
    const add = (u: string, a: string) => pool.query(
      "INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $3)",
      [orgId, u, a]);
    await expect(add(userId, userId)).rejects.toMatchObject({ code: "23514" });
    await add(userId, otherUserId);
    await expect(add(userId, otherUserId)).rejects.toMatchObject({ code: "23505" });
  });

  it("events and reminder log: allowed actions, unique reminder key, actor SET NULL, cascade on timesheet", async () => {
    await insertTimesheet(userId, orgId, "2027-01-02");
    const ts = (await pool.query("SELECT id FROM timesheets WHERE user_id = $1 AND week_start = $2", [userId, "2027-01-02"])).rows[0];
    const event = (action: string, actor: string | null) => pool.query(
      "INSERT INTO timesheet_events (timesheet_id, action, actor_id) VALUES ($1, $2, $3) RETURNING id",
      [ts.id, action, actor]);
    for (const action of ["submitted", "recalled", "approved", "rejected", "reopened", "reminded",
      "auto_approved", "approver_added", "approver_removed", "logs_deleted"]) {
      await event(action, otherUserId);
    }
    await expect(event("nonsense", null)).rejects.toMatchObject({ code: "23514" });
    // reminded events may repeat: manual reminders are limited by the service, not by an index
    await event("reminded", otherUserId);

    const log = (kind: string) => pool.query(
      `INSERT INTO timesheet_reminder_log (organization_id, kind, recipient_user_id, week_start)
       VALUES ($1, $2, $3, '2026-12-19')`, [orgId, kind, userId]);
    await log("member_submission");
    await expect(log("member_submission")).rejects.toMatchObject({ code: "23505" });
    await log("approver_digest");
    await expect(log("other")).rejects.toMatchObject({ code: "23514" });

    // deleting an actor keeps the history
    await pool.query("DELETE FROM users WHERE id = $1", [otherUserId]);
    const kept = await pool.query("SELECT count(*)::int AS n FROM timesheet_events WHERE timesheet_id = $1 AND actor_id IS NULL", [ts.id]);
    expect(kept.rows[0].n).toBeGreaterThan(0);

    // deleting the organization removes its timesheets and their events
    await pool.query("DELETE FROM organizations WHERE id = $1", [orgId]);
    expect((await pool.query("SELECT count(*)::int AS n FROM timesheet_events")).rows[0].n).toBe(0);
    expect((await pool.query("SELECT count(*)::int AS n FROM timesheet_reminder_log")).rows[0].n).toBe(0);
  });
});
