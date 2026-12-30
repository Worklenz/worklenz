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

import { randomUUID } from "crypto";
import path from "path";
import { Pool } from "pg";
import TimesheetsController from "../controllers/timesheets-controller";
import { IPassportSession } from "../interfaces/passport-session";
import { getCapabilities } from "../services/timesheets/capabilities.service";
import { getMyWeek } from "../services/timesheets/my-week.service";
import { recallWeek, submitWeek } from "../services/timesheets/submit.service";
import { TimesheetApiError } from "../services/timesheets/timesheet-errors";
import { assertWeekEditable, TimesheetLockedError } from "../services/timesheets/write-guard.service";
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
const BUSINESS = { subscription_type: "PADDLE", plan_name: "Business Plan" };
const PRO = { subscription_type: "PADDLE", plan_name: "Pro" };

integration("timesheet S4 member APIs (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s4_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let teamId: string;
  let ownerId: string;
  let adminId: string;
  let memberId: string;
  let leadId: string;
  let guestId: string;
  let projectId: string;
  let taskId: string;
  let memberRowId: string;
  let leadRowId: string;

  const id = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0].id as string;
  const sessionFor = (userId: string, plan: object = BUSINESS): IPassportSession =>
    ({ id: userId, organization_id: orgId, team_id: teamId, ...plan }) as unknown as IPassportSession;

  // Monday-based weeks (week_start_day 1), UTC. Offset 0 is the current week.
  const todayUtc = new Date().toISOString().slice(0, 10);
  const weekAt = (offset: number) => addDays(snapToWeekStart(todayUtc, 1), offset * 7);
  const log = (user: string, task: string, weekStart: string, dayOffset: number, hours: number) =>
    pool.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [
      task, user, hours * H, `${addDays(weekStart, dayOffset)}T10:00:00Z`,
    ]);
  const rowOf = async (user: string, weekStart: string) =>
    (await pool.query("SELECT * FROM timesheets WHERE user_id = $1 AND week_start = $2::date", [user, weekStart])).rows[0];
  const eventsOf = async (user: string, weekStart: string) =>
    (
      await pool.query(
        `SELECT e.action, e.comment FROM timesheet_events e JOIN timesheets t ON t.id = e.timesheet_id
          WHERE t.user_id = $1 AND t.week_start = $2::date ORDER BY e.created_at, e.id`,
        [user, weekStart]
      )
    ).rows.map(r => r.action as string);
  const expectApiError = async (promise: Promise<unknown>, status: number, code: string) => {
    const err = await promise.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(TimesheetApiError);
    expect(err).toMatchObject({ status, code });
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
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, avatar_url TEXT, timezone_id UUID REFERENCES timezones(id));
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
      CREATE TABLE notification_settings (user_id UUID NOT NULL, team_id UUID NOT NULL, PRIMARY KEY (user_id, team_id));
    `);
    const statements: string[] = [];
    const collect = { sql: (s: string) => { statements.push(s); } };
    loadMigration("1796700004000_timesheet_approvals_schema").up(collect);
    loadMigration("1796700005000_timesheet_events_resubmitted").up(collect);
    loadMigration("1796700006000_timesheet_events_metadata").up(collect);
    for (const sql of statements) await pool.query(sql);

    const roleId = async (name: string) => id("INSERT INTO roles (name) VALUES ($1) RETURNING id", [name]);
    const [ownerRole, adminRole, leadRole, memberRole] = [await roleId("Owner"), await roleId("Admin"), await roleId("Team Lead"), await roleId("Member")];

    ownerId = await id("INSERT INTO users (name) VALUES ('Olive Owner') RETURNING id");
    adminId = await id("INSERT INTO users (name) VALUES ('Adam Admin') RETURNING id");
    leadId = await id("INSERT INTO users (name) VALUES ('Lee Lead') RETURNING id");
    memberId = await id("INSERT INTO users (name) VALUES ('Mia Member') RETURNING id");
    guestId = await id("INSERT INTO users (name) VALUES ('Gus Guest') RETURNING id");
    orgId = await id("INSERT INTO organizations (user_id) VALUES ($1) RETURNING id", [ownerId]);
    teamId = await id("INSERT INTO teams (name, organization_id) VALUES ('Team A', $1) RETURNING id", [orgId]);
    const tm = (user: string, role: string, guest = false, reportsTo: string | null = null) =>
      id("INSERT INTO team_members (user_id, team_id, role_id, is_guest, reports_to_member_id) VALUES ($1, $2, $3, $4, $5) RETURNING id", [user, teamId, role, guest, reportsTo]);
    await tm(ownerId, ownerRole);
    await tm(adminId, adminRole);
    leadRowId = await tm(leadId, leadRole);
    memberRowId = await tm(memberId, memberRole, false, leadRowId);
    await tm(guestId, memberRole, true);
    projectId = await id("INSERT INTO projects (name, color_code, team_id) VALUES ('Proj', '#112233', $1) RETURNING id", [teamId]);
    taskId = await id("INSERT INTO tasks (name, project_id) VALUES ('Build it', $1) RETURNING id", [projectId]);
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
    await pool.query("TRUNCATE timesheet_settings, timesheet_member_settings, timesheet_optional_approvers");
    await pool.query("INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 1)", [orgId]);
  });

  describe("capabilities", () => {
    it("is 200 with hasTimesheet false when approvals are off, and creates nothing", async () => {
      await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
      expect(await getCapabilities(sessionFor(memberId))).toEqual({
        hasTimesheet: false, isApprover: false, canManageApprovers: false, isOrgAdmin: false, approvalsLocked: false,
        reason: "disabled",
      });
      expect((await pool.query("SELECT 1 FROM timesheets")).rowCount).toBe(0);
    });

    it("guests and exempt members get hasTimesheet false, with the reason", async () => {
      expect(await getCapabilities(sessionFor(guestId))).toMatchObject({ hasTimesheet: false, reason: "guest" });
      await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, memberId]);
      expect(await getCapabilities(sessionFor(memberId))).toMatchObject({ hasTimesheet: false, reason: "exempt" });
    });

    it("no organization is its own reason, and a person with a timesheet gets none", async () => {
      const orphan = { ...sessionFor(memberId), organization_id: undefined } as unknown as IPassportSession;
      expect(await getCapabilities(orphan)).toMatchObject({ hasTimesheet: false, reason: "no_organization" });
      expect(await getCapabilities(sessionFor(memberId))).not.toHaveProperty("reason");
    });

    it("a Pro org gets approvalsLocked true; Business gets false", async () => {
      expect((await getCapabilities(sessionFor(memberId, PRO))).approvalsLocked).toBe(true);
      expect((await getCapabilities(sessionFor(memberId, BUSINESS))).approvalsLocked).toBe(false);
    });

    it("roles: Owner, Admin, Team Lead with reports, an optional approver, a plain member", async () => {
      const caps = async (user: string) => {
        const c = await getCapabilities(sessionFor(user));
        return [c.hasTimesheet, c.isApprover, c.canManageApprovers, c.isOrgAdmin];
      };
      expect(await caps(ownerId)).toEqual([true, true, true, true]);
      expect(await caps(adminId)).toEqual([true, true, true, true]);
      expect(await caps(leadId)).toEqual([true, true, true, false]); // memberId reports to this lead (FR-14)
      expect(await caps(memberId)).toEqual([true, false, false, false]);
      await pool.query("INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $3)", [orgId, ownerId, memberId]);
      expect(await caps(memberId)).toEqual([true, true, false, false]);
    });

    it("a Team Lead with no direct report cannot manage approvers; with one it can (FR-14)", async () => {
      await pool.query("UPDATE team_members SET reports_to_member_id = NULL WHERE id = $1", [memberRowId]);
      const lonely = await getCapabilities(sessionFor(leadId));
      expect([lonely.isApprover, lonely.canManageApprovers, lonely.isOrgAdmin]).toEqual([false, false, false]);
      await pool.query("UPDATE team_members SET reports_to_member_id = $1 WHERE id = $2", [leadRowId, memberRowId]);
      const withReport = await getCapabilities(sessionFor(leadId));
      expect([withReport.isApprover, withReport.canManageApprovers, withReport.isOrgAdmin]).toEqual([true, true, false]);
    });
  });

  describe("GET /my", () => {
    it("returns the week with numbers, grid, window and the submit verdict", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await log(memberId, taskId, week, 1, 4);
      const result = await getMyWeek(sessionFor(memberId), week);

      expect(result).toMatchObject({
        weekStart: week, status: "open", editable: true, requiredSeconds: 40 * H, loggedSeconds: 12 * H, reportedSeconds: 12 * H,
        canSubmit: { allowed: true, code: null },
        window: { earliest: weekAt(-3), latest: weekAt(3), currentWeekStart: weekAt(0), previous: weekAt(-2), next: weekAt(0) },
        rejection: null,
      });
      expect(result.grid).toEqual([
        expect.objectContaining({
          taskId, taskName: "Build it", projectName: "Proj", billable: true, teamName: null,
          seconds: { [week]: 8 * H, [addDays(week, 1)]: 4 * H },
          entries: { [week]: 1, [addDays(week, 1)]: 1 },
        }),
      ]);
      expect(result.showTeamLabel).toBe(false);
    });

    it("lists the person's own entries on each row, dated in the member's timezone", async () => {
      const zone = await id("INSERT INTO timezones (name) VALUES ('Asia/Colombo') RETURNING id");
      await pool.query("UPDATE users SET timezone_id = $1 WHERE id = $2", [zone, memberId]);
      try {
        const week = weekAt(-1);
        const insert = (user: string, createdAt: string, seconds: number, description: string | null) =>
          id("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at, description) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
            taskId, user, seconds, createdAt, description,
          ]);
        // 20:00 UTC on Monday is 01:30 on Tuesday in Colombo.
        const late = await insert(memberId, `${week}T20:00:00Z`, H, "Late");
        const morning = await insert(memberId, `${week}T03:30:00Z`, 2 * H, null);
        await insert(leadId, `${week}T03:30:00Z`, H, "Not mine");

        const result = await getMyWeek(sessionFor(memberId), week);
        const tuesday = addDays(week, 1);
        expect(result.grid).toHaveLength(1);
        expect(result.grid[0].logs).toEqual([
          { id: morning, date: week, start: `${week}T09:00:00+05:30`, end: `${week}T11:00:00+05:30`, seconds: 2 * H, description: null },
          { id: late, date: tuesday, start: `${tuesday}T01:30:00+05:30`, end: `${tuesday}T02:30:00+05:30`, seconds: H, description: "Late" },
        ]);
        expect(result.grid[0]).toMatchObject({ seconds: { [week]: 2 * H, [tuesday]: H }, entries: { [week]: 1, [tuesday]: 1 }, totalSeconds: 3 * H });
      } finally {
        await pool.query("UPDATE users SET timezone_id = NULL WHERE id = $1", [memberId]);
      }
    });

    it("snaps any day to its week; an empty week still returns a verdict (NOTHING_LOGGED)", async () => {
      const week = weekAt(-1);
      const result = await getMyWeek(sessionFor(memberId), addDays(week, 3));
      expect(result.weekStart).toBe(week);
      expect(result.canSubmit).toMatchObject({ allowed: false, code: "NOTHING_LOGGED" });
    });

    it("shows the team label only when time is in more than one team", async () => {
      const team2 = await id("INSERT INTO teams (name, organization_id) VALUES ('Team B', $1) RETURNING id", [orgId]);
      const project2 = await id("INSERT INTO projects (name, color_code, team_id) VALUES ('Other', '#445566', $1) RETURNING id", [team2]);
      const task2 = await id("INSERT INTO tasks (name, project_id) VALUES ('Elsewhere', $1) RETURNING id", [project2]);
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 2);
      await log(memberId, task2, week, 0, 3);
      const result = await getMyWeek(sessionFor(memberId), week);
      expect(result.showTeamLabel).toBe(true);
      expect(result.grid.map(r => r.teamName).sort()).toEqual(["Team A", "Team B"]);
    });

    it("window limits: the edges open, one week beyond answers 400 WEEK_OUT_OF_RANGE", async () => {
      await expect(getMyWeek(sessionFor(memberId), weekAt(-3))).resolves.toMatchObject({ weekStart: weekAt(-3) });
      await expect(getMyWeek(sessionFor(memberId), weekAt(3))).resolves.toMatchObject({ weekStart: weekAt(3) });
      await expectApiError(getMyWeek(sessionFor(memberId), weekAt(-4)), 400, "WEEK_OUT_OF_RANGE");
      await expectApiError(getMyWeek(sessionFor(memberId), weekAt(4)), 400, "WEEK_OUT_OF_RANGE");
      await expectApiError(getMyWeek(sessionFor(memberId), "not-a-date"), 400, "INVALID_WEEK");
      await pool.query("UPDATE timesheet_settings SET back_weeks = 1, forward_weeks = 0");
      await expectApiError(getMyWeek(sessionFor(memberId), weekAt(-2)), 400, "WEEK_OUT_OF_RANGE");
      await expectApiError(getMyWeek(sessionFor(memberId), weekAt(1)), 400, "WEEK_OUT_OF_RANGE");
    });

    it("a rejected week shows the reason, who and when", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await getMyWeek(sessionFor(memberId), week);
      await pool.query(
        `UPDATE timesheets SET status = 'rejected', rejection_reason = 'Fix Tuesday', decided_by = $1, decided_at = now() WHERE user_id = $2`,
        [leadId, memberId]
      );
      const result = await getMyWeek(sessionFor(memberId), week);
      expect(result.status).toBe("rejected");
      expect(result.rejection).toMatchObject({ reason: "Fix Tuesday", by: "Lee Lead", byId: leadId });
      expect(result.editable).toBe(true);
    });

    it("approvers: the Team Lead and optional approvers; Owner and Admins only without a Team Lead", async () => {
      const namesFor = async (user: string) => (await getMyWeek(sessionFor(user), weekAt(-1))).approvers.map(a => a.name);
      expect(await namesFor(memberId)).toEqual(["Lee Lead"]);
      await pool.query("INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $3)", [orgId, memberId, adminId]);
      expect(await namesFor(memberId)).toEqual(["Adam Admin", "Lee Lead"]);
      expect(await namesFor(leadId)).toEqual(["Adam Admin", "Olive Owner"]);
    });

    it("decision: who approved and when; an auto-approval names nobody, even after an earlier rejection", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      expect((await getMyWeek(sessionFor(memberId), week)).decision).toBeNull();
      await pool.query("UPDATE users SET avatar_url = 'lee.png' WHERE id = $1", [leadId]);
      await pool.query("UPDATE timesheets SET status = 'approved', decided_by = $1, decided_at = now()", [leadId]);
      expect((await getMyWeek(sessionFor(memberId), week)).decision).toMatchObject({ auto: false, by: "Lee Lead", byId: leadId, avatarUrl: "lee.png" });

      await pool.query("INSERT INTO timesheet_events (timesheet_id, action, actor_id) SELECT id, 'auto_approved', $1 FROM timesheets", [memberId]);
      expect((await getMyWeek(sessionFor(memberId), week)).decision).toMatchObject({ auto: true, by: null, byId: null, avatarUrl: null });
    });

    it("submitDueAt and overdue follow the deadline offset; only an open week is overdue", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      const late = await getMyWeek(sessionFor(memberId), week);
      expect(late.submitDueAt).toBe(`${addDays(week, 6)}T23:59:00Z`);
      expect(late.overdue).toBe(true);
      expect((await getMyWeek(sessionFor(memberId), weekAt(0))).overdue).toBe(false);

      await pool.query("UPDATE timesheet_settings SET submit_deadline_offset_min = 20160"); // two weeks after
      const inTime = await getMyWeek(sessionFor(memberId), week);
      expect(inTime.submitDueAt).toBe(`${addDays(week, 21)}T00:00:00Z`);
      expect(inTime.overdue).toBe(false);

      await pool.query("UPDATE timesheet_settings SET submit_deadline_offset_min = -1");
      await submitWeek(sessionFor(memberId), week);
      expect((await getMyWeek(sessionFor(memberId), week)).overdue).toBe(false);
    });

    it("rejectedWeeks lists the person's rejected weeks of any age, newest first", async () => {
      for (const offset of [-4, -2, -1, 0]) await getMyWeek(sessionFor(memberId), weekAt(Math.max(offset, -3)));
      await pool.query("UPDATE timesheets SET status = 'rejected', decided_by = $1, decided_at = now() WHERE week_start IN ($2::date, $3::date)", [leadId, weekAt(-1), weekAt(-3)]);
      await pool.query("INSERT INTO timesheets (user_id, organization_id, week_start, period_start, period_end, timezone, status) SELECT user_id, organization_id, $1::date, period_start, period_end, timezone, 'rejected' FROM timesheets LIMIT 1", [weekAt(-5)]);
      const result = await getMyWeek(sessionFor(memberId), weekAt(0));
      expect(result.rejectedWeeks).toEqual([
        { weekStart: weekAt(-1), weekEnd: addDays(weekAt(-1), 6), by: "Lee Lead" },
        { weekStart: weekAt(-3), weekEnd: addDays(weekAt(-3), 6), by: "Lee Lead" },
        { weekStart: weekAt(-5), weekEnd: addDays(weekAt(-5), 6), by: null },
      ]);
      expect((await getMyWeek(sessionFor(leadId), weekAt(0))).rejectedWeeks).toEqual([]);
    });

    it("feature off, guest and exempt: 404 TIMESHEETS_NOT_ENABLED and no rows created", async () => {
      await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
      await expectApiError(getMyWeek(sessionFor(memberId), weekAt(-1)), 404, "TIMESHEETS_NOT_ENABLED");
      await expectApiError(submitWeek(sessionFor(memberId), weekAt(-1)), 404, "TIMESHEETS_NOT_ENABLED");
      await expectApiError(recallWeek(sessionFor(memberId), weekAt(-1)), 404, "TIMESHEETS_NOT_ENABLED");
      await pool.query("UPDATE timesheet_settings SET enabled = TRUE");
      await expectApiError(getMyWeek(sessionFor(guestId), weekAt(-1)), 404, "TIMESHEETS_NOT_ENABLED");
      await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, memberId]);
      await expectApiError(getMyWeek(sessionFor(memberId), weekAt(-1)), 404, "TIMESHEETS_NOT_ENABLED");
      expect((await pool.query("SELECT 1 FROM timesheets")).rowCount).toBe(0);
    });
  });

  describe("GET /my for an approved week", () => {
    const approveWeek = async (week: string) => {
      await submitWeek(sessionFor(memberId), week, {});
      await pool.query("UPDATE timesheets SET status = 'approved' WHERE user_id = $1 AND week_start = $2::date", [memberId, week]);
    };
    const seed = async (week: string) => {
      const day = addDays(week, 1); // Tuesday, full day off
      await pool.query("INSERT INTO member_time_off (team_member_id, start_date, end_date) VALUES ($1, $2, $2)", [memberRowId, day]);
      await log(memberId, taskId, week, 0, 8);
    };
    const totals = async (week: string) => {
      const r = await getMyWeek(sessionFor(memberId), week);
      return {
        required: r.requiredSeconds / H, reported: r.reportedSeconds / H, available: r.availableSeconds / H,
        leave: r.leaveSeconds / H, countTimeOff: r.countTimeOff,
      };
    };

    afterEach(() => pool.query("TRUNCATE member_time_off"));

    it("shows the totals it was approved with after count_time_off is turned off", async () => {
      const week = weekAt(-1);
      await seed(week);
      await approveWeek(week);
      await pool.query("UPDATE timesheet_settings SET count_time_off = FALSE");
      expect(await totals(week)).toEqual({ required: 40, reported: 16, available: 24, leave: 8, countTimeOff: true });
    });

    it("and the other way round: approved with it off, unchanged when it is turned on", async () => {
      const week = weekAt(-1);
      await seed(week);
      await pool.query("UPDATE timesheet_settings SET count_time_off = FALSE");
      await approveWeek(week);
      await pool.query("UPDATE timesheet_settings SET count_time_off = TRUE");
      expect(await totals(week)).toEqual({ required: 32, reported: 8, available: 24, leave: 0, countTimeOff: false });
    });

    it("stays live while the approved week can still be edited (lock_approved off)", async () => {
      const week = weekAt(-1);
      await seed(week);
      await approveWeek(week);
      await pool.query("UPDATE timesheet_settings SET count_time_off = FALSE, lock_approved = FALSE");
      expect(await totals(week)).toEqual({ required: 32, reported: 8, available: 24, leave: 0, countTimeOff: false });
    });

    it("a week that is not approved follows the setting", async () => {
      const week = weekAt(-1);
      await seed(week);
      await submitWeek(sessionFor(memberId), week, {});
      await pool.query("UPDATE timesheet_settings SET count_time_off = FALSE");
      expect(await totals(week)).toEqual({ required: 32, reported: 8, available: 24, leave: 0, countTimeOff: false });
    });
  });

  describe("POST /my/:week/submit", () => {
    const submitMember = (week: string, input = {}) => submitWeek(sessionFor(memberId), week, input);

    it("exactly required and below required both succeed (strict off); snapshot, version and event", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      const result = await submitMember(week, { note: " done " });
      expect(result).toMatchObject({ status: "submitted", requiredSeconds: 40 * H, reportedSeconds: 8 * H, autoApproved: false });
      const row = await rowOf(memberId, week);
      expect(row).toMatchObject({ status: "submitted", required_seconds: 40 * H, reported_seconds: 8 * H, submit_note: "done", submitted_by: memberId });
      expect(row.version).toBe(2);
      expect(await eventsOf(memberId, week)).toEqual(["submitted"]);

      const other = weekAt(-2);
      for (let day = 0; day < 5; day++) await log(memberId, taskId, other, day, 8);
      await expect(submitMember(other)).resolves.toMatchObject({ status: "submitted", reportedSeconds: 40 * H });
    });

    it("OVER_REQUIRED (one second above), NOTHING_LOGGED, STRICT_SUBMIT_SHORT and the strict exact case", async () => {
      const week = weekAt(-1);
      for (let day = 0; day < 5; day++) await log(memberId, taskId, week, day, 8);
      await pool.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, 1, $3)", [taskId, memberId, `${week}T20:00:00Z`]);
      await expectApiError(submitMember(week), 422, "OVER_REQUIRED");
      expect(await rowOf(memberId, week)).toBeUndefined(); // the failed submit rolled back, including the lazily created row

      await expectApiError(submitMember(weekAt(-2)), 422, "NOTHING_LOGGED");

      await pool.query("UPDATE timesheet_settings SET strict_submit = TRUE");
      const short = weekAt(-3);
      await log(memberId, taskId, short, 0, 8);
      await expectApiError(submitMember(short), 422, "STRICT_SUBMIT_SHORT");
      await pool.query("DELETE FROM task_work_log WHERE user_id = $1", [memberId]);
      for (let day = 0; day < 5; day++) await log(memberId, taskId, short, day, 8);
      await expect(submitMember(short)).resolves.toMatchObject({ status: "submitted" });
    });

    it("FUTURE_WEEK and TIMER_RUNNING are 422; a failed submit leaves the week open", async () => {
      await log(memberId, taskId, weekAt(1), 0, 8);
      await expectApiError(submitMember(weekAt(1)), 422, "FUTURE_WEEK");

      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await pool.query("INSERT INTO task_timers (task_id, user_id, start_time) VALUES ($1, $2, $3)", [taskId, memberId, `${week}T09:00:00Z`]);
      await expectApiError(submitMember(week), 422, "TIMER_RUNNING");
      expect((await rowOf(memberId, week))?.status ?? "open").toBe("open");
    });

    it("INVALID_STATE (409) for an already submitted or approved week; stale version is 409 STALE_VERSION", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await expectApiError(submitMember(week, { version: 99 }), 409, "STALE_VERSION");
      await submitMember(week, { version: 1 });
      await expectApiError(submitMember(week), 409, "INVALID_STATE");
      await pool.query("UPDATE timesheets SET status = 'approved'");
      await expectApiError(submitMember(week), 409, "INVALID_STATE");
    });

    it("resubmit after reject keeps the earlier reason, writes 'resubmitted', and the approver sees it", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await submitMember(week);
      await pool.query(`UPDATE timesheets SET status = 'rejected', rejection_reason = 'Add Friday', decided_by = $1, decided_at = now()`, [leadId]);
      await log(memberId, taskId, week, 4, 8); // editing a rejected week is allowed
      const result = await submitMember(week, { note: "added Friday" });
      expect(result.status).toBe("submitted");
      const row = await rowOf(memberId, week);
      expect(row).toMatchObject({ status: "submitted", rejection_reason: "Add Friday", decided_by: leadId, reported_seconds: 16 * H, submit_note: "added Friday" });
      expect(row.version).toBe(3);
      expect(await eventsOf(memberId, week)).toEqual(["submitted", "resubmitted"]);
    });

    it("auto-approves only when nobody else can approve, with the auto_approved event", async () => {
      // The Owner is the only Owner/Admin-level person for their own week only if no Admin shares a team.
      await pool.query("DELETE FROM team_members WHERE user_id = $1", [adminId]);
      const week = weekAt(-1);
      await log(ownerId, taskId, week, 0, 8);
      const result = await submitWeek(sessionFor(ownerId), week);
      expect(result).toMatchObject({ status: "approved", autoApproved: true });
      expect(await eventsOf(ownerId, week)).toEqual(["submitted", "auto_approved"]);

      // A member always has the Owner (and the lead), so they are submitted, not auto-approved.
      await log(memberId, taskId, week, 0, 8);
      await expect(submitWeek(sessionFor(memberId), week)).resolves.toMatchObject({ status: "submitted", autoApproved: false });
    });
  });

  describe("POST /my/:week/recall", () => {
    it("recall then edit: back to open, event written, logs can be saved again, then resubmit", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await submitWeek(sessionFor(memberId), week);
      await expect(assertWeekEditable(memberId, orgId, `${addDays(week, 1)}T10:00:00Z`, pool)).rejects.toBeInstanceOf(TimesheetLockedError);

      const recalled = await recallWeek(sessionFor(memberId), week);
      expect(recalled).toMatchObject({ status: "open", version: 3 });
      await expect(assertWeekEditable(memberId, orgId, `${addDays(week, 1)}T10:00:00Z`, pool)).resolves.toBeUndefined();
      await log(memberId, taskId, week, 1, 4);
      await expect(submitWeek(sessionFor(memberId), week)).resolves.toMatchObject({ reportedSeconds: 12 * H });
      expect(await eventsOf(memberId, week)).toEqual(["submitted", "recalled", "submitted"]);
    });

    it("only a Submitted week can be recalled; Approved, open and row-less weeks are 409 INVALID_STATE", async () => {
      const week = weekAt(-1);
      await expectApiError(recallWeek(sessionFor(memberId), week), 409, "INVALID_STATE");
      expect((await pool.query("SELECT 1 FROM timesheets")).rowCount).toBe(0);
      await getMyWeek(sessionFor(memberId), week);
      await expectApiError(recallWeek(sessionFor(memberId), week), 409, "INVALID_STATE");
      await pool.query("UPDATE timesheets SET status = 'approved'");
      await expectApiError(recallWeek(sessionFor(memberId), week), 409, "INVALID_STATE");
    });
  });

  describe("submit racing a log write", () => {
    // A write holds the guard's FOR SHARE on the week's row before it inserts the log (S3). Submit takes
    // FOR UPDATE, then recounts. So a log is either counted by the submit or refused: never left uncounted.
    const guardedWrite = async (week: string, hours: number): Promise<"saved" | "locked"> => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await assertWeekEditable(memberId, orgId, `${addDays(week, 1)}T10:00:00Z`, client);
        await client.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [
          taskId, memberId, hours * H, `${addDays(week, 1)}T10:00:00Z`,
        ]);
        await client.query("COMMIT");
        return "saved";
      } catch (err) {
        await client.query("ROLLBACK");
        if (err instanceof TimesheetLockedError) return "locked";
        throw err;
      } finally {
        client.release();
      }
    };

    it("a write that took its lock before the submit is counted by it", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await getMyWeek(sessionFor(memberId), week); // creates the open row

      const writer = await pool.connect();
      await writer.query("BEGIN");
      await assertWeekEditable(memberId, orgId, `${addDays(week, 1)}T10:00:00Z`, writer); // share lock held
      const submitting = submitWeek(sessionFor(memberId), week);
      await new Promise(resolve => setTimeout(resolve, 300)); // the submit is now waiting on FOR UPDATE
      await writer.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [
        taskId, memberId, 4 * H, `${addDays(week, 1)}T10:00:00Z`,
      ]);
      await writer.query("COMMIT");
      writer.release();

      await expect(submitting).resolves.toMatchObject({ status: "submitted", reportedSeconds: 12 * H });
      expect((await rowOf(memberId, week)).reported_seconds).toBe(12 * H);
    });

    it("a write after the submit is refused with TIMESHEET_LOCKED", async () => {
      const week = weekAt(-1);
      await log(memberId, taskId, week, 0, 8);
      await submitWeek(sessionFor(memberId), week);
      await expect(guardedWrite(week, 2)).resolves.toBe("locked");
    });

    it("25 random races: the stored total always equals the logs in the week", async () => {
      for (let i = 0; i < 25; i++) {
        await pool.query("TRUNCATE task_work_log, timesheets CASCADE");
        const week = weekAt(-1);
        await log(memberId, taskId, week, 0, 8);
        await getMyWeek(sessionFor(memberId), week);
        const [submitted, written] = await Promise.all([
          submitWeek(sessionFor(memberId), week).then(() => "submitted", () => "failed"),
          guardedWrite(week, 2),
        ]);
        expect(submitted).toBe("submitted");
        const stored = Number((await rowOf(memberId, week)).reported_seconds);
        const actual = Number((await pool.query("SELECT COALESCE(SUM(time_spent), 0) AS s FROM task_work_log WHERE user_id = $1", [memberId])).rows[0].s);
        expect(stored).toBe(actual);
        expect(written === "saved" ? 10 * H : 8 * H).toBe(actual);
      }
    });
  });

  describe("controller responses", () => {
    const call = async (handler: (req: never, res: never) => Promise<unknown>, req: object) => {
      const res: { statusCode: number; payload: unknown; status: (code: number) => unknown; send: (body: unknown) => unknown } = {
        statusCode: 0,
        payload: undefined,
        status(code) { this.statusCode = code; return this; },
        send(body) { this.payload = body; return this; },
      };
      await handler(req as never, res as never);
      return res;
    };

    it("maps refusals to status, code and message, and success to 200", async () => {
      const week = weekAt(-1);
      const user = sessionFor(memberId);
      const ok = await call(TimesheetsController.getMyWeek, { user, query: { week } });
      expect(ok.statusCode).toBe(200);
      expect(ok.payload).toMatchObject({ done: true, body: { weekStart: week } });

      const refused = await call(TimesheetsController.submit, { user, params: { week }, body: {} });
      expect(refused.statusCode).toBe(422);
      expect(refused.payload).toMatchObject({ done: false, body: { code: "NOTHING_LOGGED" }, message: "Nothing is logged for this week." });

      const outOfRange = await call(TimesheetsController.getMyWeek, { user, query: { week: weekAt(-9) } });
      expect(outOfRange.statusCode).toBe(400);
      expect(outOfRange.payload).toMatchObject({ body: { code: "WEEK_OUT_OF_RANGE" } });

      const caps = await call(TimesheetsController.getCapabilities, { user });
      expect(caps.statusCode).toBe(200);
    });
  });
});
