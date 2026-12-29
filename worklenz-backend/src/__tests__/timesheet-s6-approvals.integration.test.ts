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
import path from "path";
import { Pool } from "pg";
import { IPassportSession } from "../interfaces/passport-session";
import { getApprovalDetail, getApprovalQueue, getPendingCount } from "../services/timesheets/approvals-queue.service";
import { approveTimesheet, bulkApprove, rejectTimesheet, remindMembers, reopenTimesheet } from "../services/timesheets/approvals.service";
import { canApprove, listApprovableMembers } from "../services/timesheets/approvers.service";
import { saveCells } from "../services/timesheets/cells.service";
import { getMyWeek } from "../services/timesheets/my-week.service";
import { notifyTimesheetEvent } from "../services/timesheets/notify-hook";
import { recallWeek, submitWeek } from "../services/timesheets/submit.service";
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

integration("timesheet S6 approvals (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s6_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let teamA: string;
  let teamB: string;
  let taskId: string;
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
  const log = (who: string, weekStart: string, hours: number, dayOffset = 0) =>
    pool.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [
      taskId, people[who], hours * H, `${addDays(weekStart, dayOffset)}T10:00:00Z`,
    ]);
  const fill = async (who: string, weekStart: string) => {
    for (let day = 0; day < 5; day++) await log(who, weekStart, 8, day);
  };
  /** A submitted week: full (40h) unless `hours` says otherwise. */
  const submitted = async (who: string, weekStart = weekAt(-1), hours?: number) => {
    if (hours === undefined) await fill(who, weekStart);
    else await log(who, weekStart, hours);
    await submitWeek(session(who), weekStart);
    return (await rowOf(who, weekStart)) as { id: string; version: number };
  };
  const rowOf = async (who: string, weekStart = weekAt(-1)) =>
    (await pool.query("SELECT * FROM timesheets WHERE user_id = $1 AND week_start = $2::date", [people[who], weekStart])).rows[0];
  const eventsOf = async (timesheetId: string) =>
    (await pool.query("SELECT action, comment, metadata, actor_id FROM timesheet_events WHERE timesheet_id = $1 ORDER BY created_at, id", [timesheetId])).rows;
  const rowCount = async () => Number((await pool.query("SELECT COUNT(*) AS n FROM timesheets")).rows[0].n);
  const refused = async (promise: Promise<unknown>, status: number, code: string) => {
    const err = await promise.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(TimesheetApiError);
    expect(err).toMatchObject({ status, code });
    return (err as TimesheetApiError).details;
  };
  const queueOf = async (who: string, week = weekAt(-1)) => getApprovalQueue(session(who), { week });
  const namesIn = async (who: string) => (await queueOf(who)).rows.map(r => r.member.name).sort();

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
      member_time_off, timesheets, timesheet_settings, timesheet_member_settings, timesheet_optional_approvers CASCADE`);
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
    const project = await id("INSERT INTO projects (name, color_code, team_id) VALUES ('Proj', '#112233', $1) RETURNING id", [teamA]);
    taskId = await id("INSERT INTO tasks (name, project_id) VALUES ('Build it', $1) RETURNING id", [project]);
    await pool.query("INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 1)", [orgId]);
    (notifyTimesheetEvent as jest.Mock).mockClear();
  });

  describe("who can approve", () => {
    it.each([
      ["Team Lead one", "leadA", "mia", true],
      ["Team Lead two", "leadB", "mia", true],
      ["Owner", "owner", "mia", true],
      ["Owner, no shared team", "owner", "sam", true],
      ["Admin sharing a team", "adminA", "mia", true],
      ["Admin not sharing a team", "adminA", "sam", false],
      ["the other team's Admin", "adminB", "sam", true],
      ["optional approver", "olga", "mia", true],
      ["optional approver, someone else", "olga", "sam", false],
      ["Team Lead, not their report", "leadA", "sam", false],
      ["plain member", "sam", "mia", false],
      ["guest as approver", "guest", "mia", false],
      ["guest's week", "owner", "guest", false],
      ["self: member", "mia", "mia", false],
      ["self: owner", "owner", "owner", false],
    ])("%s", async (_name, actor, subject, expected) => {
      expect(await canApprove(people[actor], people[subject], orgId)).toBe(expected);
    });

    it("a guest named as optional approver gets no rights", async () => {
      await pool.query("INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $3)", [orgId, people.sam, people.guest]);
      expect(await canApprove(people.guest, people.sam, orgId)).toBe(false);
      await refused(queueOf("guest"), 403, "NOT_APPROVER");
    });

    it("the queue's set and canApprove agree for every pair", async () => {
      for (const actor of Object.keys(people)) {
        const listed = new Set((await listApprovableMembers(people[actor], orgId)).map(m => m.id));
        for (const subject of Object.keys(people)) {
          expect([actor, subject, listed.has(people[subject])]).toEqual([actor, subject, await canApprove(people[actor], people[subject], orgId)]);
        }
      }
    });
  });

  describe("GET /approvals", () => {
    it("lists every approvable member, row or not, and creates no rows", async () => {
      expect(await namesIn("leadA")).toEqual(["Mia Member"]);
      expect(await namesIn("olga")).toEqual(["Mia Member"]);
      expect(await namesIn("adminA")).toEqual(["Lee Lead", "Mia Member", "Olive Owner"]);
      const all = await queueOf("owner");
      expect(all.rows).toHaveLength(7); // everyone but the owner and the guest
      expect(all.counts).toEqual({ open: 7, submitted: 0, approved: 0, rejected: 0 });
      expect(all.rows[0]).toMatchObject({
        timesheetId: null, status: "open", version: null, requiredSeconds: 40 * H, reportedSeconds: 0,
        short: false, overdue: true, submitDueAt: `${addDays(weekAt(-1), 6)}T23:59:00Z`, decision: null,
      });
      expect(await rowCount()).toBe(0);
    });

    it("the current week is listed as due, not overdue; forward and too-old weeks are refused", async () => {
      const now = await queueOf("leadA", weekAt(0));
      expect(now.rows[0]).toMatchObject({ status: "open", overdue: false, submitDueAt: `${addDays(weekAt(0), 6)}T23:59:00Z` });
      await refused(queueOf("leadA", weekAt(1)), 400, "WEEK_OUT_OF_RANGE");
      await refused(queueOf("leadA", weekAt(-4)), 400, "WEEK_OUT_OF_RANGE");
    });

    it("shows status, short, resubmitted and counts; status and teamId filter the rows", async () => {
      await submitted("mia", weekAt(-1), 8);
      const sam = await submitted("sam");
      await rejectTimesheet(session("owner"), sam.id, { version: sam.version, reason: "Split Friday" });
      await submitWeek(session("sam"), weekAt(-1));

      const queue = await getApprovalQueue(session("owner"), { week: weekAt(-1), status: "submitted" });
      expect(queue.counts).toEqual({ open: 5, submitted: 2, approved: 0, rejected: 0 });
      const byName = Object.fromEntries(queue.rows.map(r => [r.member.name, r]));
      expect(byName["Mia Member"]).toMatchObject({ short: true, availableSeconds: 32 * H, resubmitted: false, version: 2 });
      expect(byName["Sam Member"]).toMatchObject({ short: false, resubmitted: true, version: 4 });

      const teamOnly = await getApprovalQueue(session("owner"), { week: weekAt(-1), teamId: teamA });
      expect(teamOnly.rows.map(r => r.member.name).sort()).toEqual(["Ana Admin", "Lee Lead", "Mia Member"]);
      await refused(getApprovalQueue(session("owner"), { status: "nope" }), 400, "INVALID_STATUS");
    });

    it("leaves out exempt members; a non-approver gets 403; feature off is 404", async () => {
      await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, people.sam]);
      expect(await namesIn("owner")).not.toContain("Sam Member");
      await refused(queueOf("sam"), 403, "NOT_APPROVER");
      await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
      await refused(queueOf("owner"), 404, "TIMESHEETS_NOT_ENABLED");
    });

    it("50 members: logs the time taken", async () => {
      for (let i = 0; i < 50; i++) {
        await addPerson(`bulk${i}`, `Bulk ${String(i).padStart(2, "0")}`);
        await join(`bulk${i}`, teamA, "Member", { reportsTo: rows.leadA });
        if (i % 2 === 0) await log(`bulk${i}`, weekAt(-1), 8);
      }
      const started = Date.now();
      const queue = await queueOf("leadA");
      process.stdout.write(`      approvals queue, ${queue.rows.length} members: ${Date.now() - started} ms\n`);
      expect(queue.rows).toHaveLength(51);
      expect(await rowCount()).toBe(0);
    });
  });

  describe("GET /approvals/:id", () => {
    it("returns the week like GET /my, with note, approvers, previous rejection and events", async () => {
      const first = await submitted("mia", weekAt(-1), 8);
      await rejectTimesheet(session("leadA"), first.id, { version: first.version, reason: "Add Friday" });
      await submitWeek(session("mia"), weekAt(-1), { note: "added" });

      const mine = await getMyWeek(session("mia"), weekAt(-1));
      const detail = await getApprovalDetail(session("leadB"), first.id);
      expect(mine.timesheetId).toBe(first.id);
      expect(detail).toMatchObject({
        status: "submitted", submitNote: "added", short: true, version: 4,
        previousRejection: { reason: "Add Friday", by: "Lee Lead" },
      });
      expect(detail.grid).toEqual(mine.grid);
      expect(detail.leave).toEqual(mine.leave);
      expect(detail.days).toEqual(mine.days);
      expect(detail.approvers.map(a => a.name)).toEqual(["Lee Lead", "Lou Lead", "Olga Optional"]);
      expect(detail.events.map(e => e.action)).toEqual(["submitted", "rejected", "resubmitted"]);
    });

    it("a non-approver, the owner of the week and an unknown id are refused", async () => {
      const sheet = await submitted("mia");
      await refused(getApprovalDetail(session("sam"), sheet.id), 403, "NOT_APPROVER");
      await refused(getApprovalDetail(session("mia"), sheet.id), 403, "NOT_APPROVER");
      await refused(getApprovalDetail(session("owner"), randomUUID()), 404, "TIMESHEET_NOT_FOUND");
      await refused(getApprovalDetail(session("owner"), "x"), 404, "TIMESHEET_NOT_FOUND");
    });
  });

  describe("approve and reject", () => {
    it("approve snapshots the totals, writes the event and calls the hook", async () => {
      const sheet = await submitted("mia");
      const result = await approveTimesheet(session("leadA"), sheet.id, { version: sheet.version });
      expect(result).toEqual({ id: sheet.id, status: "approved", version: 3, short: false });
      expect(await rowOf("mia")).toMatchObject({ status: "approved", decided_by: people.leadA, required_seconds: 40 * H, reported_seconds: 40 * H });
      expect((await eventsOf(sheet.id)).pop()).toMatchObject({ action: "approved", actor_id: people.leadA, metadata: null });
      expect(notifyTimesheetEvent).toHaveBeenLastCalledWith(expect.objectContaining({ event: "approved", actorId: people.leadA }));
    });

    it("nobody approves or rejects their own week", async () => {
      const sheet = await submitted("adminA");
      await refused(approveTimesheet(session("adminA"), sheet.id, { version: 2 }), 403, "SELF_APPROVAL");
      await refused(rejectTimesheet(session("adminA"), sheet.id, { version: 2, reason: "x" }), 403, "SELF_APPROVAL");
      await refused(approveTimesheet(session("sam"), sheet.id, { version: 2 }), 403, "NOT_APPROVER");
    });

    it("a short week needs confirmShort, and the event records it", async () => {
      const sheet = await submitted("mia", weekAt(-1), 8);
      expect(await refused(approveTimesheet(session("leadA"), sheet.id, { version: 2 }), 422, "SHORT_NEEDS_CONFIRM")).toEqual({ missingSeconds: 32 * H });
      expect((await rowOf("mia")).status).toBe("submitted");
      await expect(approveTimesheet(session("leadA"), sheet.id, { version: 2, confirmShort: true })).resolves.toMatchObject({ short: true });
      expect((await eventsOf(sheet.id)).pop()?.metadata).toEqual({ short: true });
      expect((await getApprovalDetail(session("leadA"), sheet.id)).events.pop()).toMatchObject({ action: "approved", short: true });
    });

    it("stores the totals the approver saw: totals that moved since are refused", async () => {
      const sheet = await submitted("mia", weekAt(-1), 8);
      const seen = (await queueOf("leadA")).rows[0];
      await pool.query("INSERT INTO member_time_off (team_member_id, start_date, end_date) VALUES ($1, $2, $2)", [rows.miaA, `${addDays(weekAt(-1), 1)}T00:00:00Z`]);
      const input = { version: 2, confirmShort: true, requiredSeconds: seen.requiredSeconds, reportedSeconds: seen.reportedSeconds };
      const now = await refused(approveTimesheet(session("leadA"), sheet.id, input), 409, "TOTALS_CHANGED");
      expect(now).toEqual({ requiredSeconds: 40 * H, reportedSeconds: 16 * H });
      await approveTimesheet(session("leadA"), sheet.id, { ...input, ...now });
      expect((await rowOf("mia")).reported_seconds).toBe(16 * H);
    });

    it("a missing version is 400, a stale one 409; only a submitted week can be approved", async () => {
      const sheet = await submitted("mia");
      await refused(approveTimesheet(session("leadA"), sheet.id, {}), 400, "VERSION_REQUIRED");
      await refused(rejectTimesheet(session("leadA"), sheet.id, { reason: "x" }), 400, "VERSION_REQUIRED");
      await refused(reopenTimesheet(session("leadA"), sheet.id, { reason: "x" }), 400, "VERSION_REQUIRED");
      expect((await bulkApprove(session("leadA"), { items: [{ id: sheet.id }] })).results[0]).toMatchObject({ statusCode: 400, code: "VERSION_REQUIRED" });
      await refused(approveTimesheet(session("leadA"), sheet.id, { version: 1 }), 409, "STALE_VERSION");
      await refused(rejectTimesheet(session("leadA"), sheet.id, { version: 1, reason: "x" }), 409, "STALE_VERSION");
      await pool.query("UPDATE timesheets SET status = 'open'");
      await refused(approveTimesheet(session("leadA"), sheet.id, { version: 2 }), 409, "INVALID_STATE");
    });

    it("two approvers at once: one wins, the other gets ALREADY_DECIDED with who and when", async () => {
      for (let i = 0; i < 10; i++) {
        await pool.query("TRUNCATE task_work_log, timesheets CASCADE");
        const sheet = await submitted("mia");
        const results = await Promise.allSettled([
          approveTimesheet(session("leadA"), sheet.id, { version: 2 }),
          rejectTimesheet(session("leadB"), sheet.id, { version: 2, reason: "No" }),
        ]);
        expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
        const row = await rowOf("mia");
        const winner = row.status === "approved" ? { name: "Lee Lead", id: people.leadA } : { name: "Lou Lead", id: people.leadB };
        const loser = results.find(r => r.status === "rejected") as PromiseRejectedResult;
        expect(loser.reason).toMatchObject({
          status: 409, code: "ALREADY_DECIDED",
          details: { status: row.status, decidedBy: winner.name, decidedById: winner.id, decidedAt: row.decided_at },
        });
        expect(row.version).toBe(3);
      }
    });

    it("reject needs a reason; from approved it works inside the back window only", async () => {
      const sheet = await submitted("mia");
      await refused(rejectTimesheet(session("leadA"), sheet.id, { version: 2, reason: "  " }), 422, "REASON_REQUIRED");
      await approveTimesheet(session("leadA"), sheet.id, { version: 2 });
      await expect(rejectTimesheet(session("leadA"), sheet.id, { version: 3, reason: "Wrong task" })).resolves.toMatchObject({ status: "rejected" });
      expect(await rowOf("mia")).toMatchObject({ status: "rejected", rejection_reason: "Wrong task" });
      expect((await eventsOf(sheet.id)).pop()).toMatchObject({ action: "rejected", comment: "Wrong task" });

      const old = await submitted("sam", weekAt(-3));
      await approveTimesheet(session("owner"), old.id, { version: 2 });
      await pool.query("UPDATE timesheet_settings SET back_weeks = 2");
      await refused(rejectTimesheet(session("owner"), old.id, { version: 3, reason: "late" }), 403, "REJECT_WINDOW_CLOSED");
      expect((await rowOf("sam", weekAt(-3))).status).toBe("approved");
    });
  });

  describe("bulk approve", () => {
    it("one short item without the flag: the others are approved; with the flag it is approved", async () => {
      const mia = await submitted("mia");
      const sam = await submitted("sam", weekAt(-1), 8);
      const lead = await submitted("leadA");
      const items = [mia, sam, lead].map(s => ({ id: s.id, version: 2 }));

      const first = await bulkApprove(session("owner"), { items });
      expect(first.allApproved).toBe(false);
      expect(first.results.map(r => r.ok)).toEqual([true, false, true]);
      expect(first.results[1]).toMatchObject({ id: sam.id, statusCode: 422, code: "SHORT_NEEDS_CONFIRM", missingSeconds: 32 * H });
      expect((await rowOf("sam")).status).toBe("submitted");

      const second = await bulkApprove(session("owner"), { items: [items[1]], confirmShort: true });
      expect(second).toEqual({ allApproved: true, results: [{ ok: true, id: sam.id, status: "approved", version: 3, short: true }] });
    });

    it("one stale item does not stop the rest", async () => {
      const mia = await submitted("mia");
      const sam = await submitted("sam");
      const result = await bulkApprove(session("owner"), { items: [{ id: mia.id, version: 1 }, { id: sam.id, version: 2 }] });
      expect(result.results).toEqual([
        expect.objectContaining({ id: mia.id, ok: false, statusCode: 409, code: "STALE_VERSION" }),
        expect.objectContaining({ id: sam.id, ok: true }),
      ]);
      await refused(bulkApprove(session("owner"), { items: [] }), 400, "INVALID_ITEMS");
    });
  });

  describe("reopen", () => {
    const approved = async (who: string, week: string) => {
      const sheet = await submitted(who, week);
      await approveTimesheet(session("owner"), sheet.id, { version: 2 });
      return sheet.id;
    };
    const reopen = (who: string, sheetId: string, version = 3) => reopenTimesheet(session(who), sheetId, { version, reason: "Fix" });

    it("approved goes back to open, with the reason on the event; a reason is required", async () => {
      const sheetId = await approved("mia", weekAt(-1));
      await refused(reopenTimesheet(session("leadA"), sheetId, { version: 3 }), 422, "REASON_REQUIRED");
      await expect(reopen("leadA", sheetId)).resolves.toMatchObject({ status: "open", version: 4 });
      expect(await rowOf("mia")).toMatchObject({ status: "open", decided_by: null, submitted_at: null, reported_seconds: null });
      expect((await eventsOf(sheetId)).pop()).toMatchObject({ action: "reopened", comment: "Fix", actor_id: people.leadA });
      await refused(reopen("leadB", sheetId, 4), 409, "INVALID_STATE");
    });

    it("outside the window: a Team Lead and an optional approver cannot, an Admin and the Owner can", async () => {
      const first = await approved("mia", weekAt(-3));
      await pool.query("UPDATE timesheet_settings SET back_weeks = 2");
      await refused(reopen("leadA", first), 403, "REOPEN_WINDOW_CLOSED");
      await refused(reopen("olga", first), 403, "REOPEN_WINDOW_CLOSED");
      await refused(reopen("sam", first), 403, "NOT_APPROVER");
      await expect(reopen("adminA", first)).resolves.toMatchObject({ status: "open" });
    });

    it("your own week: only when it was auto-approved", async () => {
      const mine = await approved("adminA", weekAt(-1));
      await refused(reopen("adminA", mine), 403, "SELF_APPROVAL");

      // With no other Owner or Admin in their teams, the owner's week has nobody to approve it.
      await pool.query("DELETE FROM team_members WHERE user_id = $1", [people.adminA]);
      await fill("owner", weekAt(-2));
      await expect(submitWeek(session("owner"), weekAt(-2))).resolves.toMatchObject({ autoApproved: true });
      const auto = (await rowOf("owner", weekAt(-2))).id as string;
      await refused(reopen("leadA", auto, 2), 403, "NOT_APPROVER");
      await expect(reopen("owner", auto, 2)).resolves.toMatchObject({ status: "open" });
    });
  });

  describe("old weeks sent back to the member", () => {
    /** An approved week `weeksAgo` old, made inside a wide window which then closes to 3 weeks. */
    const oldApproved = async (weeksAgo: number) => {
      await pool.query("UPDATE timesheet_settings SET back_weeks = 12");
      const sheet = await submitted("mia", weekAt(-weeksAgo));
      await approveTimesheet(session("leadA"), sheet.id, { version: 2 });
      await pool.query("UPDATE timesheet_settings SET back_weeks = 3");
      return sheet.id;
    };
    const open = (week: string) => getMyWeek(session("mia"), week);

    it("an admin reopens an 8-week-old week: the member opens, edits and resubmits it", async () => {
      const week = weekAt(-8);
      const sheetId = await oldApproved(8);
      await expect(open(week)).resolves.toMatchObject({ status: "approved", editable: false });
      await reopenTimesheet(session("adminA"), sheetId, { version: 3, reason: "Fix Monday" });

      const mine = await open(week);
      expect(mine).toMatchObject({ status: "open", editable: true, canSubmit: { allowed: true } });
      expect(mine.window).toMatchObject({ previous: null, next: weekAt(-3) });
      await assertWeekEditable(people.mia, orgId, `${week}T10:00:00Z`, pool);
      await pool.query("DELETE FROM task_work_log WHERE user_id = $1 AND created_at = $2", [people.mia, `${week}T10:00:00Z`]);
      await expect(submitWeek(session("mia"), week)).resolves.toMatchObject({ status: "submitted", reportedSeconds: 32 * H });
    });

    it("a rejected old week opens, resubmits and is listed in rejectedWeeks", async () => {
      await pool.query("UPDATE timesheet_settings SET back_weeks = 12");
      const sheet = await submitted("mia", weekAt(-8));
      await pool.query("UPDATE timesheet_settings SET back_weeks = 3");
      await rejectTimesheet(session("leadA"), sheet.id, { version: 2, reason: "Again" });

      expect((await open(weekAt(0))).rejectedWeeks.map(w => w.weekStart)).toEqual([weekAt(-8)]);
      await expect(open(weekAt(-8))).resolves.toMatchObject({ status: "rejected" });
      await expect(submitWeek(session("mia"), weekAt(-8))).resolves.toMatchObject({ status: "submitted" });
    });

    it("a resubmitted old week reloads, can be recalled, and is read only once approved", async () => {
      const week = weekAt(-8);
      const sheetId = await oldApproved(8);
      await reopenTimesheet(session("adminA"), sheetId, { version: 3, reason: "Fix" });
      await submitWeek(session("mia"), week);

      await expect(open(week)).resolves.toMatchObject({ status: "submitted", editable: false });
      await expect(recallWeek(session("mia"), week)).resolves.toMatchObject({ status: "open" });
      await expect(open(week)).resolves.toMatchObject({ status: "open", editable: true });

      await submitWeek(session("mia"), week);
      await approveTimesheet(session("leadA"), sheetId, { version: (await rowOf("mia", week)).version });
      await expect(open(week)).resolves.toMatchObject({ status: "approved", editable: false });
      await expect(assertWeekEditable(people.mia, orgId, `${week}T10:00:00Z`, pool)).rejects.toMatchObject({
        details: { openable: true },
      });
      await refused(recallWeek(session("mia"), week), 409, "INVALID_STATE");

      // lock_approved off keeps recent approved weeks editable, never one before the window.
      await pool.query("UPDATE timesheet_settings SET lock_approved = FALSE");
      await expect(open(week)).resolves.toMatchObject({ editable: false });
      await refused(saveCells(session("mia"), week, [{ taskId, date: week, seconds: H }]), 400, "WEEK_OUT_OF_RANGE");
    });

    it("old weeks that were never submitted stay out of range", async () => {
      await refused(open(weekAt(-8)), 400, "WEEK_OUT_OF_RANGE");
      await refused(submitWeek(session("mia"), weekAt(-8)), 400, "WEEK_OUT_OF_RANGE");
      // A reminder creates the row, which still was never submitted.
      await pool.query("UPDATE timesheet_settings SET back_weeks = 12");
      await remindMembers(session("leadA"), { week: weekAt(-7), userIds: [people.mia] });
      await pool.query("UPDATE timesheet_settings SET back_weeks = 3");
      expect(await rowOf("mia", weekAt(-7))).toBeDefined();
      await refused(open(weekAt(-7)), 400, "WEEK_OUT_OF_RANGE");
      await refused(recallWeek(session("mia"), weekAt(-7)), 400, "WEEK_OUT_OF_RANGE");
    });
  });

  describe("remind", () => {
    const remind = (who: string, targets: string[], now?: Date) =>
      remindMembers(session(who), { week: weekAt(-1), userIds: targets.map(t => people[t]) }, now);

    it("once per member per day, per-user results, with the event", async () => {
      const first = await remind("owner", ["mia", "owner", "guest"]);
      expect(first.results).toEqual([
        { userId: people.mia, ok: true },
        expect.objectContaining({ userId: people.owner, ok: false, code: "NOT_APPROVER" }),
        expect.objectContaining({ userId: people.guest, ok: false, code: "NOT_APPROVER" }),
      ]);
      expect(await rowCount()).toBe(1);
      const row = await rowOf("mia");
      expect(row.last_reminded_at).not.toBeNull();
      expect((await eventsOf(row.id)).map(e => e.action)).toEqual(["reminded"]);

      expect((await remind("leadA", ["mia"])).results[0]).toMatchObject({ ok: false, code: "ALREADY_SENT" });
      const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
      expect((await remind("leadA", ["mia"], tomorrow)).results[0]).toMatchObject({ ok: true });
    });

    it("two reminders at once send one", async () => {
      const results = await Promise.all([remind("leadA", ["mia"]), remind("leadB", ["mia"])]);
      expect(results.map(r => r.results[0].ok).sort()).toEqual([false, true]);
      expect((await eventsOf((await rowOf("mia")).id)).length).toBe(1);
    });

    it("a submitted week is not reminded", async () => {
      await submitted("mia");
      expect((await remind("leadA", ["mia"])).results[0]).toMatchObject({ ok: false, code: "NOT_PENDING" });
    });
  });

  describe("queue additions", () => {
    it("pending-count counts submitted weeks, not people, inside the window only", async () => {
      const count = async (who: string) => (await getPendingCount(session(who))).count;
      expect(await count("leadA")).toBe(0);
      await submitted("mia", weekAt(-1));
      await submitted("mia", weekAt(-2));
      await submitted("sam", weekAt(-1));
      expect([await count("leadA"), await count("owner"), await count("adminA")]).toEqual([2, 3, 2]);
      await pool.query("UPDATE timesheet_settings SET back_weeks = 1");
      expect(await count("owner")).toBe(2);
      await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, people.sam]);
      expect(await count("owner")).toBe(1);
      await refused(getPendingCount(session("sam")), 403, "NOT_APPROVER");
    });

    it("returns the teams of everyone listed, also while one is filtered", async () => {
      const names = async (teamId?: string) => (await getApprovalQueue(session("owner"), { teamId })).teams.map(t => t.name);
      expect(await names()).toEqual(["Team A", "Team B"]);
      expect(await names(teamA)).toEqual(["Team A", "Team B"]);
      expect((await queueOf("leadA", weekAt(0))).teams.map(t => t.name)).toEqual(["Team A", "Team B"]);
    });

    it("remindedToday follows the reminder", async () => {
      expect((await queueOf("leadA")).rows[0].remindedToday).toBe(false);
      await remindMembers(session("leadA"), { week: weekAt(-1), userIds: [people.mia] });
      expect((await queueOf("leadA")).rows[0].remindedToday).toBe(true);
      const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
      expect((await getApprovalQueue(session("leadA"), { week: weekAt(-1) }, pool, tomorrow)).rows[0].remindedToday).toBe(false);
    });
  });

  describe("how far back the queue goes", () => {
    it("Owners and Admins go back 52 weeks; Team Leads and optional approvers keep the back window", async () => {
      for (const who of ["owner", "adminA"]) {
        const queue = await queueOf(who, weekAt(-52));
        expect(queue.window).toEqual({ earliest: weekAt(-52), latest: weekAt(0), backEarliest: weekAt(-3) });
        await refused(queueOf(who, weekAt(-53)), 400, "WEEK_OUT_OF_RANGE");
      }
      for (const who of ["leadA", "olga"]) {
        expect((await queueOf(who, weekAt(-3))).window).toMatchObject({ earliest: weekAt(-3), backEarliest: weekAt(-3) });
        await refused(queueOf(who, weekAt(-4)), 400, "WEEK_OUT_OF_RANGE");
        await refused(remindMembers(session(who), { week: weekAt(-4), userIds: [people.mia] }), 400, "WEEK_OUT_OF_RANGE");
      }
      expect(await rowCount()).toBe(0);
    });

    it("an old week is remindable only when the member can open it", async () => {
      const remind = async () => (await remindMembers(session("owner"), { week: weekAt(-8), userIds: [people.mia] })).results[0];
      const miaRow = async () => (await queueOf("owner", weekAt(-8))).rows.find(r => r.member.name === "Mia Member");

      expect(await miaRow()).toMatchObject({ status: "open", remindable: false });
      expect(await remind()).toMatchObject({ ok: false, code: "WEEK_OUT_OF_RANGE" });
      expect(await rowCount()).toBe(0);

      await pool.query("UPDATE timesheet_settings SET back_weeks = 12");
      const sheet = await submitted("mia", weekAt(-8));
      await pool.query("UPDATE timesheet_settings SET back_weeks = 3");
      await rejectTimesheet(session("owner"), sheet.id, { version: 2, reason: "Again" });
      expect(await miaRow()).toMatchObject({ status: "rejected", remindable: true });
      expect(await remind()).toMatchObject({ ok: true });
    });

    it("pending-count stays on the back window", async () => {
      await pool.query("UPDATE timesheet_settings SET back_weeks = 12");
      await submitted("mia", weekAt(-8));
      await pool.query("UPDATE timesheet_settings SET back_weeks = 3");
      expect((await getPendingCount(session("owner"))).count).toBe(0);
    });
  });

  describe("routes", () => {
    it("every approvals route is behind the Business gate", async () => {
      const express = (await import("express")).default;
      const router = (await import("../routes/apis/timesheets-api-router")).default;
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        (req as unknown as { user: object }).user = { id: people.owner, organization_id: orgId, subscription_type: "PADDLE", plan_name: req.get("x-plan") };
        next();
      });
      app.use(router);
      const server = app.listen(0);
      try {
        const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        const call = async (method: string, url: string, plan: string) =>
          (await fetch(base + url, { method, headers: { "x-plan": plan, "content-type": "application/json" } })).status;
        const uuid = randomUUID();
        for (const [method, url] of [
          ["GET", "/approvals"], ["GET", "/approvals/pending-count"], ["GET", `/approvals/${uuid}`], ["POST", `/approvals/${uuid}/approve`], ["POST", `/approvals/${uuid}/reject`],
          ["POST", `/approvals/${uuid}/reopen`], ["POST", "/approvals/bulk-approve"], ["POST", "/approvals/remind"],
        ]) {
          expect([url, await call(method, url, "Pro")]).toEqual([url, 403]);
          expect([url, await call(method, url, "Business Plan")]).not.toEqual([url, 403]);
        }
      } finally {
        server.close();
      }
    });
  });
});
