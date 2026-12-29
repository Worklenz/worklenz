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
jest.mock("../services/timesheets/notify-hook", () => ({ notifyTimesheetEvent: jest.fn() }));

import { randomUUID } from "crypto";
import express from "express";
import path from "path";
import { Pool } from "pg";
import { IPassportSession } from "../interfaces/passport-session";
import timesheetsApiRouter from "../routes/apis/timesheets-api-router";
import { remindMembers } from "../services/timesheets/approvals.service";
import { getMyWeek } from "../services/timesheets/my-week.service";
import { getSettings, listMemberSettings, updateMemberSettings, updateSettings } from "../services/timesheets/settings-admin.service";
import { TimesheetApiError } from "../services/timesheets/timesheet-errors";
import { assertWeekEditable } from "../services/timesheets/write-guard.service";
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

integration("timesheet S9 settings (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s9_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let teamA: string;
  let teamB: string;
  const roles: Record<string, string> = {};
  const people: Record<string, string> = {};
  const rows: Record<string, string> = {};

  const id = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0].id as string;
  const session = (who: string): IPassportSession =>
    ({
      id: people[who] ?? who, organization_id: orgId, team_id: teamA,
      subscription_type: "PADDLE", plan_name: "Business Plan",
    }) as unknown as IPassportSession;

  // Monday-based weeks, UTC. Offset 0 is the current week.
  const todayUtc = new Date().toISOString().slice(0, 10);
  const weekAt = (offset: number) => addDays(snapToWeekStart(todayUtc, 1), offset * 7);
  const refused = async (promise: Promise<unknown>, status: number, code: string) => {
    const err = await promise.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(TimesheetApiError);
    expect(err).toMatchObject({ status, code });
    return (err as TimesheetApiError).details;
  };

  async function addPerson(key: string, name: string): Promise<string> {
    people[key] = await id("INSERT INTO users (name) VALUES ($1) RETURNING id", [name]);
    return people[key];
  }
  const join = async (who: string, team: string, role: string, extra: { guest?: boolean; reportsTo?: string } = {}) =>
    id("INSERT INTO team_members (user_id, team_id, role_id, is_guest, reports_to_member_id) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
      people[who], team, roles[role], extra.guest ?? false, extra.reportsTo ?? null,
    ]);

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL });
    await admin.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL, options: `-c search_path=${schema},public`, max: 10 });
    mockPool = pool;
    await pool.query(`
      CREATE TABLE organizations (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID, hours_per_day NUMERIC(4,2) DEFAULT 8.0);
      CREATE TABLE timezones (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT NOT NULL);
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, email TEXT, avatar_url TEXT, timezone_id UUID REFERENCES timezones(id));
      CREATE TABLE teams (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, organization_id UUID REFERENCES organizations(id));
      CREATE TABLE roles (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT NOT NULL);
      CREATE TABLE team_members (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), user_id UUID, team_id UUID, role_id UUID,
        reports_to_member_id UUID, is_guest BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT '2000-01-01T00:00:00Z');
      CREATE TABLE projects (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, color_code TEXT, team_id UUID);
      CREATE TABLE tasks (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, billable BOOLEAN DEFAULT TRUE, project_id UUID, parent_task_id UUID);
      CREATE TABLE task_work_log (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), time_spent NUMERIC NOT NULL DEFAULT 0,
        task_id UUID NOT NULL, user_id UUID NOT NULL, description TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE task_timers (task_id UUID NOT NULL, user_id UUID NOT NULL, start_time TIMESTAMPTZ NOT NULL, PRIMARY KEY (task_id, user_id));
      CREATE TABLE member_time_off (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), team_member_id UUID NOT NULL,
        start_date TIMESTAMPTZ NOT NULL, end_date TIMESTAMPTZ NOT NULL, is_full_day BOOLEAN DEFAULT TRUE, hours_off NUMERIC(4,2),
        status VARCHAR(20) NOT NULL DEFAULT 'approved');
      CREATE TABLE organization_working_days (organization_id UUID UNIQUE NOT NULL, monday BOOLEAN DEFAULT TRUE, tuesday BOOLEAN DEFAULT TRUE,
        wednesday BOOLEAN DEFAULT TRUE, thursday BOOLEAN DEFAULT TRUE, friday BOOLEAN DEFAULT TRUE, saturday BOOLEAN DEFAULT FALSE, sunday BOOLEAN DEFAULT FALSE);
      CREATE TABLE organization_holidays (organization_id UUID NOT NULL, date DATE NOT NULL, is_recurring BOOLEAN DEFAULT FALSE,
        name TEXT NOT NULL, UNIQUE (organization_id, date));
      CREATE TABLE audit_events (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), organization_id UUID, team_id UUID, actor_user_id UUID,
        actor_name TEXT, category TEXT, event_type TEXT, description TEXT, old_value TEXT, new_value TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp());
      CREATE TABLE notification_settings (user_id UUID NOT NULL, team_id UUID NOT NULL, PRIMARY KEY (user_id, team_id));
    `);
    const statements: string[] = [];
    const collect = { sql: (s: string) => { statements.push(s); } };
    loadMigration("1796700004000_timesheet_approvals_schema").up(collect);
    loadMigration("1796700005000_timesheet_events_resubmitted").up(collect);
    loadMigration("1796700006000_timesheet_events_metadata").up(collect);
    loadMigration("1796700007000_timesheet_email_on_approve").up(collect);
    for (const sql of statements) await pool.query(sql);
    for (const name of ["Owner", "Admin", "Team Lead", "Member"]) {
      roles[name] = await id("INSERT INTO roles (name) VALUES ($1) RETURNING id", [name]);
    }
  });

  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  /**
   * Team A: owner, adminA, leadA, mia (reports to leadA), guest. Team B: adminB, leadB, sam (no lead).
   * mia is also in team B and reports to leadB there, so she has two Team Leads. olga is her optional approver.
   */
  beforeEach(async () => {
    await pool.query(`TRUNCATE organizations, teams, users, team_members, projects, tasks, task_work_log, task_timers,
      member_time_off, audit_events, organization_working_days, timesheets, timesheet_settings, timesheet_member_settings, timesheet_optional_approvers CASCADE`);
    for (const [key, name] of [
      ["owner", "Olive Owner"], ["adminA", "Ana Admin"], ["adminB", "Ben Admin"], ["leadA", "Lee Lead"],
      ["leadB", "Lou Lead"], ["mia", "Mia Member"], ["sam", "Sam Member"], ["olga", "Olga Optional"], ["guest", "Gus Guest"],
    ]) await addPerson(key, name);
    orgId = await id("INSERT INTO organizations (user_id) VALUES ($1) RETURNING id", [people.owner]);
    teamA = await id("INSERT INTO teams (name, organization_id) VALUES ('Team A', $1) RETURNING id", [orgId]);
    teamB = await id("INSERT INTO teams (name, organization_id) VALUES ('Team B', $1) RETURNING id", [orgId]);
    await join("owner", teamA, "Owner");
    await join("adminA", teamA, "Admin");
    await join("adminB", teamB, "Admin");
    rows.leadA = await join("leadA", teamA, "Team Lead");
    rows.leadB = await join("leadB", teamB, "Team Lead");
    rows.miaA = await join("mia", teamA, "Member", { reportsTo: rows.leadA });
    await join("mia", teamB, "Member", { reportsTo: rows.leadB });
    await join("sam", teamB, "Member");
    await join("olga", teamB, "Member");
    await join("guest", teamA, "Member", { guest: true });
    await pool.query("INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $3)", [orgId, people.mia, people.olga]);
    await pool.query("INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 1)", [orgId]);
  });

  const save = (body: unknown, who = "owner") => updateSettings(session(who), body);
  const settingsNow = async () => (await getSettings(session("owner"))).settings;
  const reset = () => pool.query("DELETE FROM timesheet_settings");
  /** Audit writes are deferred, so wait for the expected number. */
  const audited = async (count: number) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await pool.query("SELECT description, old_value, new_value, actor_user_id FROM audit_events ORDER BY created_at");
      if (rows.length >= count) return rows;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error("audit entries missing");
  };

  describe("reading", () => {
    it("gives the defaults and the computed weekly hours when nothing is saved", async () => {
      await reset();
      const reply = await getSettings(session("owner"));
      expect(reply).toMatchObject({ approvalsLocked: false, approvalsEnabledAt: null, weekStartLocked: false, computedWeeklyHours: 40 });
      expect(reply.settings).toMatchObject({ enabled: false, weekStartDay: 1, weeklyHours: null, submitDeadlineOffsetMin: -1, emailOnApprove: false });
    });

    it("computes the hours from hours per day and working days", async () => {
      await pool.query("UPDATE organizations SET hours_per_day = 6");
      await pool.query("INSERT INTO organization_working_days (organization_id, friday) VALUES ($1, FALSE)", [orgId]);
      expect((await getSettings(session("owner"))).computedWeeklyHours).toBe(24);
    });
  });

  describe("validation", () => {
    it.each([
      ["weekStartDay", 7], ["weekStartDay", -1], ["weekStartDay", 1.5],
      ["weeklyHours", 0], ["weeklyHours", -2], ["weeklyHours", 169], ["weeklyHours", "40"],
      ["backWeeks", 13], ["backWeeks", -1], ["forwardWeeks", 13],
      ["maxOptionalApprovers", 11], ["maxOptionalApprovers", -1],
      ["submitDeadlineOffsetMin", -1441], ["submitDeadlineOffsetMin", 8640],
      ["approvalDeadlineOffsetMin", 18719],
      ["enabled", "yes"], ["countTimeOff", 1], ["strictSubmit", null], ["lockApproved", "false"],
      ["emailEnabled", 0], ["emailOnApprove", "no"], ["autoRemindMembers", null],
      ["autoRemindApprovers", 2], ["reportsApprovedOnly", "true"],
      ["approvalsEnabledAt", "2020-01-01"], ["constructor", 1],
    ])("refuses %s = %p", async (field, value) => {
      const details = await refused(save({ [field]: value }), 422, "INVALID_SETTING");
      expect(details).toEqual({ field });
    });

    it("saves every valid field", async () => {
      const update = {
        weekStartDay: 6, weeklyHours: 37.5, countTimeOff: false, strictSubmit: true,
        submitDeadlineOffsetMin: 1439, approvalDeadlineOffsetMin: 4319, backWeeks: 12, forwardWeeks: 0,
        maxOptionalApprovers: 10, emailEnabled: false, emailOnApprove: true, autoRemindMembers: false,
        autoRemindApprovers: false, lockApproved: false, reportsApprovedOnly: true,
      };
      await save(update);
      expect(await settingsNow()).toEqual({ enabled: true, ...update });
      await save({ weeklyHours: null });
      expect((await settingsNow()).weeklyHours).toBeNull();
    });

    it("keeps the approval deadline at or after the submission deadline", async () => {
      await refused(save({ submitDeadlineOffsetMin: 5000 }), 422, "DEADLINE_ORDER");
      await refused(save({ approvalDeadlineOffsetMin: -2 }), 422, "DEADLINE_ORDER");
      await expect(save({ submitDeadlineOffsetMin: 5000, approvalDeadlineOffsetMin: 5000 })).resolves.toBeDefined();
    });

    it("saves nothing when one field is refused", async () => {
      await refused(save({ backWeeks: 5, forwardWeeks: 99 }), 422, "INVALID_SETTING");
      expect((await settingsNow()).backWeeks).toBe(3);
    });
  });

  describe("week start", () => {
    it("changes while there is no timesheet, and locks after the first one", async () => {
      await save({ weekStartDay: 6 });
      await getMyWeek(session("sam"), undefined);
      expect((await getSettings(session("owner"))).weekStartLocked).toBe(true);
      await refused(save({ weekStartDay: 0 }), 422, "WEEK_START_LOCKED");
      await expect(save({ weekStartDay: 6, backWeeks: 2 })).resolves.toBeDefined();
    });
  });

  describe("turning on and off", () => {
    const stamp = async () => (await pool.query("SELECT approvals_enabled_at AS at FROM timesheet_settings")).rows[0].at as Date | null;

    it("sets approvals_enabled_at the first time only", async () => {
      await reset();
      await save({ backWeeks: 2 });
      expect(await stamp()).toBeNull();
      await save({ enabled: true });
      const first = await stamp();
      expect(first).toBeInstanceOf(Date);
      await save({ enabled: false });
      await save({ enabled: true });
      expect(await stamp()).toEqual(first);
    });

    it("off keeps the data and stops the lock and reminders", async () => {
      await getMyWeek(session("sam"), undefined);
      await pool.query("UPDATE timesheets SET status = 'approved'");
      const now = new Date();
      await expect(assertWeekEditable(people.sam, orgId, now)).rejects.toThrow();
      await save({ enabled: false });
      await expect(assertWeekEditable(people.sam, orgId, now)).resolves.toBeUndefined();
      await refused(remindMembers(session("adminB"), { week: weekAt(0), userIds: [people.sam] }), 404, "TIMESHEETS_NOT_ENABLED");
      expect((await pool.query("SELECT 1 FROM timesheets")).rows).toHaveLength(1);
    });
  });

  describe("members", () => {
    it("pages and searches active non-guests", async () => {
      const page = await listMemberSettings(session("owner"), { pageSize: "3", page: "2" });
      expect(page).toMatchObject({ total: 8, page: 2, pageSize: 3 });
      expect(page.members.map(m => m.name)).toEqual(["Lou Lead", "Mia Member", "Olga Optional"]);
      const found = await listMemberSettings(session("owner"), { search: "member" });
      expect(found.members.map(m => m.name)).toEqual(["Mia Member", "Sam Member"]);
      expect((await listMemberSettings(session("owner"), { search: "%" })).total).toBe(0);
    });

    it("an override changes the required hours of GET /my, and clearing it restores them", async () => {
      const required = async () => (await getMyWeek(session("sam"), undefined)).requiredSeconds / 3600;
      expect(await required()).toBe(40);
      await updateMemberSettings(session("owner"), { userId: people.sam, weeklyHoursOverride: 20 });
      expect(await required()).toBe(20);
      await updateMemberSettings(session("owner"), { userId: people.sam, weeklyHoursOverride: null });
      expect(await required()).toBe(40);
    });

    it("an exempt member has no timesheet", async () => {
      await updateMemberSettings(session("owner"), { userId: people.sam, exempt: true });
      await refused(getMyWeek(session("sam"), undefined), 404, "TIMESHEETS_NOT_ENABLED");
      expect((await listMemberSettings(session("owner"), { search: "Sam" })).members[0].exempt).toBe(true);
    });

    it.each([
      [{ weeklyHoursOverride: 0 }, "weeklyHoursOverride"],
      [{ weeklyHoursOverride: 200 }, "weeklyHoursOverride"],
      [{ exempt: "yes" }, "exempt"],
      [{}, "body"],
    ])("refuses %p", async (body, field) => {
      expect(await refused(updateMemberSettings(session("owner"), { userId: people.sam, ...body }), 422, "INVALID_SETTING")).toEqual({ field });
    });

    it.each(["guest", "stranger"])("refuses a %s", async who => {
      const userId = who === "guest" ? people.guest : randomUUID();
      await refused(updateMemberSettings(session("owner"), { userId, exempt: true }), 404, "MEMBER_NOT_FOUND");
    });
  });

  describe("audit", () => {
    it("records who changed what, old to new, once per changed value", async () => {
      await save({ backWeeks: 5, forwardWeeks: 3 }, "adminA");
      await updateMemberSettings(session("owner"), { userId: people.sam, weeklyHoursOverride: 20, exempt: false });
      expect(await audited(2)).toEqual([
        { description: "Timesheet setting backWeeks changed", old_value: "3", new_value: "5", actor_user_id: people.adminA },
        { description: "Timesheet weekly hours of Sam Member changed", old_value: "default", new_value: "20", actor_user_id: people.owner },
      ]);
    });
  });

  describe("routes", () => {
    const call = async (who: string, plan: string, method: string, url: string, body?: unknown) => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        req.user = { ...session(who), plan_name: plan } as unknown as Express.User;
        next();
      });
      app.use(timesheetsApiRouter);
      const server = app.listen(0);
      try {
        const { port } = server.address() as { port: number };
        const reply = await fetch(`http://127.0.0.1:${port}${url}`, {
          method,
          headers: { "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        });
        return { status: reply.status, body: (await reply.json()) as { body?: Record<string, unknown> } };
      } finally {
        server.close();
      }
    };

    it.each(["leadA", "mia", "guest"])("%s gets 403 on every settings route", async who => {
      expect((await call(who, "Business Plan", "GET", "/settings")).status).toBe(403);
      expect((await call(who, "Business Plan", "PUT", "/settings", { backWeeks: 1 })).status).toBe(403);
      expect((await call(who, "Business Plan", "GET", "/settings/members")).status).toBe(403);
      expect((await call(who, "Business Plan", "PUT", "/settings/members", { userId: people.sam, exempt: true })).status).toBe(403);
    });

    it.each(["owner", "adminB"])("%s reads and writes", async who => {
      expect((await call(who, "Business Plan", "PUT", "/settings", { backWeeks: 1 })).status).toBe(200);
      expect((await call(who, "Business Plan", "GET", "/settings")).status).toBe(200);
      expect((await call(who, "Business Plan", "PUT", "/settings/members", { userId: people.sam, exempt: true })).status).toBe(200);
      expect((await call(who, "Business Plan", "GET", "/settings/members?search=sam")).status).toBe(200);
    });

    it("on Pro reads, refuses writes, and still allows turning off", async () => {
      const read = await call("owner", "Pro Plan", "GET", "/settings");
      expect(read.status).toBe(200);
      expect(read.body.body).toMatchObject({ approvalsLocked: true });
      expect((await call("owner", "Pro Plan", "PUT", "/settings", { backWeeks: 1 })).status).toBe(403);
      expect((await call("owner", "Pro Plan", "PUT", "/settings", { enabled: true })).status).toBe(403);
      expect((await call("owner", "Pro Plan", "PUT", "/settings", { enabled: false, backWeeks: 1 })).status).toBe(403);
      expect((await call("owner", "Pro Plan", "PUT", "/settings/members", { userId: people.sam, exempt: true })).status).toBe(403);
      expect((await call("owner", "Pro Plan", "PUT", "/settings", { enabled: false })).status).toBe(200);
      expect((await settingsNow()).enabled).toBe(false);
    });
  });
});
