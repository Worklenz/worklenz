jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import { randomUUID } from "crypto";
import path from "path";
import { Pool } from "pg";
import { getUserWeekHours } from "../services/timesheets/week.service";

interface Migration {
  up(pgm: { sql(statement: string): void }): void;
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration: Migration = require(path.join(__dirname, "../../database/pg-migrations/1796700004000_timesheet_approvals_schema"));
// The capacity function, so that leave days can be compared with what capacity reads.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const capacityMigration: Migration = require(path.join(__dirname, "../../database/pg-migrations/1796700001000_capacity_approved_only"));

// Must point to a disposable database. Application DB_* credentials are never used.
const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;

integration("timesheet S2 week service (database)", () => {
  jest.setTimeout(60000);
  const schema = `ts_s2_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let otherOrgId: string;
  let userId: string;
  let teamA: string;
  let teamB: string;
  let memberA: string;
  let memberB: string;
  let taskA: string;
  let taskB: string;
  let otherOrgTask: string;

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await pool.query(sql, params)).rows[0] as T;
  const id = async (sql: string, params: unknown[] = []) => (await one<{ id: string }>(sql, params)).id;
  const week = (day: string) => getUserWeekHours(userId, orgId, day, { db: pool, env: {} });
  const log = (task: string, at: string, hours: number, user = userId) =>
    pool.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [task, user, hours * H, at]);
  const clean = () => pool.query("TRUNCATE task_work_log, member_time_off, organization_holidays, timesheets, timesheet_events");

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL });
    await admin.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL, options: `-c search_path=${schema},public`, max: 10 });
    // Stand-ins for the tables the service reads, with the columns it uses.
    await pool.query(`
      CREATE TABLE organizations (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), hours_per_day NUMERIC(4,2) DEFAULT 8.0);
      CREATE TABLE timezones (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT NOT NULL);
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), timezone_id UUID REFERENCES timezones(id));
      CREATE TABLE teams (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), organization_id UUID REFERENCES organizations(id));
      CREATE TABLE team_members (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID, team_id UUID, is_guest BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT '2000-01-01T00:00:00Z');
      CREATE TABLE projects (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), team_id UUID, name TEXT, color_code TEXT);
      CREATE TABLE project_member_allocations (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), team_member_id UUID,
        project_id UUID, allocated_from DATE, allocated_to DATE, seconds_per_day NUMERIC);
      CREATE TABLE tasks (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), project_id UUID);
      CREATE TABLE task_work_log (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), time_spent NUMERIC NOT NULL DEFAULT 0,
        task_id UUID NOT NULL, user_id UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE member_time_off (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), team_member_id UUID NOT NULL,
        start_date TIMESTAMPTZ NOT NULL, end_date TIMESTAMPTZ NOT NULL, is_full_day BOOLEAN DEFAULT TRUE, hours_off NUMERIC(4,2),
        status VARCHAR(20) NOT NULL DEFAULT 'approved', type VARCHAR(20));
      CREATE TABLE organization_working_days (organization_id UUID UNIQUE NOT NULL, monday BOOLEAN DEFAULT TRUE, tuesday BOOLEAN DEFAULT TRUE,
        wednesday BOOLEAN DEFAULT TRUE, thursday BOOLEAN DEFAULT TRUE, friday BOOLEAN DEFAULT TRUE, saturday BOOLEAN DEFAULT FALSE, sunday BOOLEAN DEFAULT FALSE);
      CREATE TABLE organization_holidays (organization_id UUID NOT NULL, date DATE NOT NULL, is_recurring BOOLEAN DEFAULT FALSE,
        name TEXT NOT NULL, UNIQUE (organization_id, date));
      CREATE TABLE notification_settings (user_id UUID NOT NULL, team_id UUID NOT NULL, PRIMARY KEY (user_id, team_id));
    `);
    const statements: string[] = [];
    migration.up({ sql: s => { statements.push(s); } });
    capacityMigration.up({ sql: s => { statements.push(s); } });
    for (const sql of statements) await pool.query(sql);

    orgId = await id("INSERT INTO organizations DEFAULT VALUES RETURNING id");
    await pool.query("INSERT INTO organization_working_days (organization_id) VALUES ($1)", [orgId]);
    otherOrgId = await id("INSERT INTO organizations DEFAULT VALUES RETURNING id");
    const tz = await id("INSERT INTO timezones (name) VALUES ('Asia/Colombo') RETURNING id");
    userId = await id("INSERT INTO users (timezone_id) VALUES ($1) RETURNING id", [tz]);
    teamA = await id("INSERT INTO teams (organization_id) VALUES ($1) RETURNING id", [orgId]);
    teamB = await id("INSERT INTO teams (organization_id) VALUES ($1) RETURNING id", [orgId]);
    const otherTeam = await id("INSERT INTO teams (organization_id) VALUES ($1) RETURNING id", [otherOrgId]);
    memberA = await id("INSERT INTO team_members (user_id, team_id) VALUES ($1, $2) RETURNING id", [userId, teamA]);
    memberB = await id("INSERT INTO team_members (user_id, team_id) VALUES ($1, $2) RETURNING id", [userId, teamB]);
    await pool.query("INSERT INTO team_members (user_id, team_id) VALUES ($1, $2)", [userId, otherTeam]);
    const project = (team: string) => id("INSERT INTO projects (team_id) VALUES ($1) RETURNING id", [team]);
    taskA = await id("INSERT INTO tasks (project_id) VALUES ($1) RETURNING id", [await project(teamA)]);
    taskB = await id("INSERT INTO tasks (project_id) VALUES ($1) RETURNING id", [await project(teamB)]);
    otherOrgTask = await id("INSERT INTO tasks (project_id) VALUES ($1) RETURNING id", [await project(otherTeam)]);
    await pool.query(
      `INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 6)`, [orgId]);
  });

  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  beforeEach(clean);

  // Saturday 2026-03-21 .. Friday 2026-03-27, Asia/Colombo (UTC+5:30)
  it("1. a log at 23:30 local on Friday belongs to Friday, and 00:00 Saturday is next week", async () => {
    await log(taskA, "2026-03-27T18:00:00Z", 1); // 23:30 Fri
    await log(taskA, "2026-03-27T18:30:00Z", 2); // 00:00 Sat (next week)
    const result = await week("2026-03-25");
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.days[6].loggedSeconds).toBe(1 * H);
    expect(result.loggedSeconds).toBe(1 * H);
    expect(result.periodStart.toISOString()).toBe("2026-03-20T18:30:00.000Z");
  });

  it("6. counts logs from every team in the org, not another org's", async () => {
    await log(taskA, "2026-03-23T05:00:00Z", 3);
    await log(taskB, "2026-03-24T05:00:00Z", 2);
    await log(otherOrgTask, "2026-03-24T06:00:00Z", 7);
    const result = await week("2026-03-25");
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.loggedSeconds).toBe(5 * H);
  });

  it("5. the same leave booked in two teams counts once; pending is listed, not counted", async () => {
    const book = (member: string, from: string, to: string, status = "approved", full = true, hours: number | null = null) =>
      pool.query(
        "INSERT INTO member_time_off (team_member_id, start_date, end_date, status, is_full_day, hours_off) VALUES ($1, $2, $3, $4, $5, $6)",
        [member, from, to, status, full, hours]);
    await book(memberA, "2026-03-24", "2026-03-24");
    await book(memberB, "2026-03-24", "2026-03-24");
    await book(memberA, "2026-03-25", "2026-03-25", "approved", false, 3);
    await book(memberB, "2026-03-26", "2026-03-26", "pending");
    await book(memberB, "2026-03-27", "2026-03-27", "cancelled");
    const result = await week("2026-03-25");
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.leaveSeconds).toBe((8 + 3) * H);
    expect(result.pendingLeave).toEqual([{ date: "2026-03-26", seconds: 8 * H }]);
  });

  it.each(["America/New_York", "UTC", "Asia/Colombo"])(
    "leave falls on the same days as capacity for a member in %s",
    async zone => {
      const original = await id("SELECT timezone_id AS id FROM users WHERE id = $1", [userId]);
      const zoneId = await id("INSERT INTO timezones (name) VALUES ($1) RETURNING id", [zone]);
      await pool.query("UPDATE users SET timezone_id = $1 WHERE id = $2", [zoneId, userId]);
      // Plain dates, as the time-off API writes them. The week is Saturday 21 to Friday 27 March.
      const book = (from: string, to: string, full = true, hours: number | null = null) =>
        pool.query(
          "INSERT INTO member_time_off (team_member_id, start_date, end_date, is_full_day, hours_off) VALUES ($1, $2, $3, $4, $5)",
          [memberA, from, to, full, hours]);
      await book("2026-03-20", "2026-03-20"); // the Friday before: not this week
      await book("2026-03-23", "2026-03-23"); // Monday, full day
      await book("2026-03-24", "2026-03-24", false, 4);
      await book("2026-03-27", "2026-03-30"); // Friday, running into next week
      const result = await week("2026-03-25");
      const capacity = await pool.query(
        `SELECT date::text AS date, time_off_hours::float AS hours
           FROM calculate_member_capacity_scoped($1::uuid, $2::date, $3::date, NULL::uuid[])
          WHERE time_off_hours > 0 ORDER BY date`,
        [memberA, "2026-03-21", "2026-03-27"]);
      await pool.query("UPDATE users SET timezone_id = $1 WHERE id = $2", [original, userId]);
      if (!result.hasTimesheet) throw new Error("expected a timesheet");
      expect(result.timezone).toBe(zone);
      const days = result.days.filter(d => d.leaveSeconds > 0).map(d => ({ date: d.date, hours: d.leaveSeconds / H }));
      expect(days).toEqual([
        { date: "2026-03-23", hours: 8 },
        { date: "2026-03-24", hours: 4 },
        { date: "2026-03-27", hours: 8 },
      ]);
      expect(capacity.rows).toEqual(days);
    });

  it("3. one holiday gives 32h, a recurring holiday from another year matches", async () => {
    expect(((await week("2026-03-25")) as { requiredSeconds: number }).requiredSeconds).toBe(40 * H);
    await pool.query("INSERT INTO organization_holidays (organization_id, date, is_recurring, name) VALUES ($1, '2019-03-25', TRUE, 'Anniversary')", [orgId]);
    const result = await week("2026-03-25");
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.requiredSeconds).toBe(32 * H);
    expect(result.holidays).toEqual([{ date: "2026-03-25", name: "Anniversary" }]);
  });

  it("count_time_off on: 40 / X+8, off: 32 / X", async () => {
    await log(taskA, "2026-03-23T05:00:00Z", 10);
    await pool.query("INSERT INTO member_time_off (team_member_id, start_date, end_date) VALUES ($1, '2026-03-24', '2026-03-24')", [memberA]);
    const on = await week("2026-03-25");
    if (!on.hasTimesheet) throw new Error("expected a timesheet");
    expect([on.requiredSeconds, on.reportedSeconds]).toEqual([40 * H, 18 * H]);
    await pool.query("UPDATE timesheet_settings SET count_time_off = FALSE WHERE organization_id = $1", [orgId]);
    const off = await week("2026-03-25");
    if (!off.hasTimesheet) throw new Error("expected a timesheet");
    expect([off.requiredSeconds, off.reportedSeconds]).toEqual([32 * H, 10 * H]);
    await pool.query("UPDATE timesheet_settings SET count_time_off = TRUE WHERE organization_id = $1", [orgId]);
  });

  it("4. a member override replaces the target", async () => {
    await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, weekly_hours_override) VALUES ($1, $2, 20)", [orgId, userId]);
    const result = await week("2026-03-25");
    await pool.query("DELETE FROM timesheet_member_settings");
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.requiredSeconds).toBe(20 * H);
  });

  it("9. calls made at the same moment create exactly one row", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => week("2026-03-25")));
    const ids = new Set(results.map(r => (r.hasTimesheet ? r.timesheet?.id : null)));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toBeTruthy();
    const count = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM timesheets WHERE user_id = $1 AND organization_id = $2", [userId, orgId]);
    expect(count.n).toBe(1);
  });

  it("7. a timezone change does not rewrite the stored period", async () => {
    const first = await week("2026-03-25");
    const la = await id("INSERT INTO timezones (name) VALUES ('Etc/GMT+8') RETURNING id");
    await pool.query("UPDATE users SET timezone_id = $1 WHERE id = $2", [la, userId]);
    const second = await week("2026-03-25");
    const next = await week("2026-04-01");
    const original = await id("SELECT id FROM timezones WHERE name = 'Asia/Colombo'");
    await pool.query("UPDATE users SET timezone_id = $1 WHERE id = $2", [original, userId]);
    if (!first.hasTimesheet || !second.hasTimesheet || !next.hasTimesheet) throw new Error("expected timesheets");
    expect(second.timezone).toBe("Asia/Colombo");
    expect(second.periodStart).toEqual(first.periodStart);
    expect(next.timezone).toBe("Etc/GMT+8");
  });

  it("8. an exempt member and a guest in every active team have no timesheet", async () => {
    await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, userId]);
    expect(await week("2026-03-25")).toEqual({ hasTimesheet: false, reason: "exempt" });
    await pool.query("DELETE FROM timesheet_member_settings");

    await pool.query("UPDATE team_members SET is_guest = TRUE WHERE id IN ($1, $2)", [memberA, memberB]);
    expect(await week("2026-03-25")).toEqual({ hasTimesheet: false, reason: "guest" });
    await pool.query("UPDATE team_members SET is_guest = FALSE WHERE id = $1", [memberB]);
    expect((await week("2026-03-25")).hasTimesheet).toBe(true);
    await pool.query("UPDATE team_members SET is_guest = FALSE");
  });

  it("a week before approvals were enabled creates no row; the enable week does", async () => {
    await pool.query("UPDATE timesheet_settings SET approvals_enabled_at = '2026-03-25T04:00:00Z' WHERE organization_id = $1", [orgId]);
    const before = await week("2026-03-14");
    const first = await week("2026-03-25");
    await pool.query("UPDATE timesheet_settings SET approvals_enabled_at = NULL WHERE organization_id = $1", [orgId]);
    if (!before.hasTimesheet || !first.hasTimesheet) throw new Error("expected timesheets");
    expect(before.preApprovals).toBe(true);
    expect(before.timesheet).toBeNull();
    expect(first.preApprovals).toBe(false);
    const count = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM timesheets");
    expect(count.n).toBe(1);
  });
});
