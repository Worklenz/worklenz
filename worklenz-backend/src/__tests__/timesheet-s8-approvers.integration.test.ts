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
import { getApprovalQueue } from "../services/timesheets/approvals-queue.service";
import {
  addOptionalApprover,
  canApprove,
  listManagedApprovers,
  removeOptionalApprover,
} from "../services/timesheets/approvers.service";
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

integration("timesheet S8 approvers (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s8_${randomUUID().replace(/-/g, "")}`;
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
    await pool.query("INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 1)", [orgId]);
  });

  const add = (actor: string, subject: string, approver: string) =>
    addOptionalApprover(session(actor), people[subject], people[approver]);
  const remove = (actor: string, subject: string, approver: string) =>
    removeOptionalApprover(session(actor), people[subject], people[approver]);
  const optionalOf = async (subject: string) =>
    (
      await pool.query(
        `SELECT u.name FROM timesheet_optional_approvers oa JOIN users u ON u.id = oa.approver_user_id
          WHERE oa.user_id = $1 ORDER BY u.name`,
        [people[subject]]
      )
    ).rows.map(r => r.name as string);
  const events = async (subject: string) =>
    (
      await pool.query(
        `SELECT e.action, e.actor_id, e.comment, t.week_start::text AS week
           FROM timesheet_events e JOIN timesheets t ON t.id = e.timesheet_id
          WHERE t.user_id = $1 ORDER BY e.created_at, e.id`,
        [people[subject]]
      )
    ).rows;
  const membersOf = async (who: string, teamId?: string) =>
    (await listManagedApprovers(session(who), teamId)).members.map(m => m.user.name).sort();
  const rowFor = async (who: string, subject: string) => {
    const list = await listManagedApprovers(session(who));
    const member = list.members.find(m => m.user.id === people[subject]);
    if (!member) throw new Error(`${who} does not manage ${subject}`);
    const names = (ids: string[]) => list.people.filter(p => ids.includes(p.id)).map(p => p.name).sort();
    return {
      mandatory: member.mandatory.map(p => p.name).sort(),
      fallback: member.fallback.map(p => p.name).sort(),
      optional: member.optional.map(p => p.name).sort(),
      candidates: names(member.candidateIds),
    };
  };
  const max = (n: number) => pool.query("UPDATE timesheet_settings SET max_optional_approvers = $1", [n]);

  describe("who manages whom", () => {
    it.each([
      // [caller, the members they see]
      ["owner", ["Ana Admin", "Ben Admin", "Lee Lead", "Lou Lead", "Mia Member", "Olga Optional", "Sam Member"]],
      ["adminA", ["Lee Lead", "Mia Member", "Olive Owner"]],
      ["adminB", ["Lou Lead", "Mia Member", "Olga Optional", "Sam Member"]],
      ["leadA", ["Mia Member"]],
      ["leadB", ["Mia Member"]],
    ])("%s", async (who, members) => {
      expect(await membersOf(who)).toEqual(members);
    });

    it.each(["mia", "sam", "olga", "guest"])("%s cannot manage anyone", async who => {
      await refused(listManagedApprovers(session(who)), 403, "NOT_APPROVER_MANAGER");
      await refused(add(who, "sam", "olga"), 403, who === "sam" ? "OWN_APPROVERS" : "NOT_APPROVER_MANAGER");
      await refused(remove(who, "adminA", "olga"), 403, "NOT_APPROVER_MANAGER");
    });

    it("a Team Lead manages direct reports only", async () => {
      await refused(add("leadA", "sam", "olga"), 403, "NOT_APPROVER_MANAGER");
      await refused(remove("leadA", "sam", "olga"), 403, "NOT_APPROVER_MANAGER");
    });

    it("an Admin manages only members of a shared team", async () => {
      await refused(add("adminA", "sam", "olga"), 403, "NOT_APPROVER_MANAGER");
    });

    it("the organization Owner manages a member of a team they are not in", async () => {
      await expect(add("owner", "sam", "olga")).resolves.toMatchObject({ changed: true });
      await expect(remove("owner", "sam", "olga")).resolves.toMatchObject({ changed: true });
    });

    it.each(["owner", "adminA", "leadA"])("%s cannot change their own approvers", async who => {
      await refused(add(who, who, "olga"), 403, "OWN_APPROVERS");
      await refused(remove(who, who, "olga"), 403, "OWN_APPROVERS");
      expect(await membersOf(who)).not.toContain(who);
    });

    it("filters by team, and leaves out exempt members and guests", async () => {
      expect(await membersOf("adminB", teamB)).toEqual(["Lou Lead", "Mia Member", "Olga Optional", "Sam Member"]);
      expect(await membersOf("owner", teamB)).toEqual(["Ben Admin", "Lou Lead", "Mia Member", "Olga Optional", "Sam Member"]);
      await pool.query(
        "INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)",
        [orgId, people.sam]
      );
      expect(await membersOf("adminB")).not.toContain("Sam Member");
    });

    it("shows Team Leads as mandatory, else the fallback, and the optional approvers", async () => {
      expect(await rowFor("leadA", "mia")).toMatchObject({
        mandatory: ["Lee Lead", "Lou Lead"],
        fallback: [],
        optional: ["Olga Optional"],
      });
      expect(await rowFor("adminB", "sam")).toMatchObject({
        mandatory: [],
        fallback: ["Ben Admin", "Olive Owner"],
        optional: [],
      });
    });
  });

  describe("who can be added", () => {
    it("a Team Lead adds someone from a shared team, not someone from another team only", async () => {
      // Mia moves out of team B, so team B people no longer share a team with her.
      await pool.query("DELETE FROM team_members WHERE user_id = $1 AND team_id = $2", [people.mia, teamB]);
      await expect(add("leadA", "mia", "adminA")).resolves.toMatchObject({ changed: true });
      await refused(add("leadA", "mia", "sam"), 422, "APPROVER_NOT_ELIGIBLE");
      expect(await optionalOf("mia")).toEqual(["Ana Admin", "Olga Optional"]);
      expect((await rowFor("leadA", "mia")).candidates).toEqual(["Olive Owner"]);
    });

    it("an Admin adds anyone in the organization", async () => {
      // adminA shares no team with sam's colleagues, but shares team A with mia.
      await pool.query("DELETE FROM team_members WHERE user_id = $1 AND team_id = $2", [people.mia, teamB]);
      expect((await rowFor("adminA", "mia")).candidates).toContain("Sam Member");
      await expect(add("adminA", "mia", "sam")).resolves.toMatchObject({ changed: true });
      expect(await optionalOf("mia")).toEqual(["Olga Optional", "Sam Member"]);
    });

    it.each([
      ["a guest", "guest"],
      ["their Team Lead", "leadB"],
    ])("refuses %s", async (_name, approver) => {
      await refused(add("owner", "mia", approver), 422, "APPROVER_NOT_ELIGIBLE");
    });

    it("refuses the member, a stranger and a malformed id", async () => {
      await refused(add("owner", "mia", "mia"), 422, "SELF_APPROVER");
      await refused(addOptionalApprover(session("owner"), people.mia, randomUUID()), 422, "APPROVER_NOT_ELIGIBLE");
      await refused(addOptionalApprover(session("owner"), people.mia, "x"), 422, "APPROVER_NOT_ELIGIBLE");
    });

    it("the database refuses a member as their own approver", async () => {
      await expect(
        pool.query(
          "INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $2)",
          [orgId, people.mia]
        )
      ).rejects.toThrow(/not_self/);
    });
  });

  describe("the limit", () => {
    it("allows up to the setting, then 422", async () => {
      await add("owner", "mia", "sam");
      await add("owner", "mia", "adminA");
      const details = await refused(add("owner", "mia", "adminB"), 422, "MAX_OPTIONAL_APPROVERS");
      expect(details).toEqual({ max: 3 });
      expect(await optionalOf("mia")).toHaveLength(3);
    });

    it("follows a changed setting, down to none", async () => {
      await max(0);
      await refused(add("adminB", "sam", "olga"), 422, "MAX_OPTIONAL_APPROVERS");
    });

    it("does not count an approver who has left", async () => {
      await max(1);
      await pool.query("UPDATE team_members SET active = FALSE WHERE user_id = $1", [people.olga]);
      await expect(add("owner", "mia", "sam")).resolves.toMatchObject({ changed: true });
    });

    it("two adds at once cannot both take the last place", async () => {
      await max(2);
      const results = await Promise.allSettled([add("owner", "mia", "sam"), add("owner", "mia", "adminA")]);
      expect(results.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(await optionalOf("mia")).toHaveLength(2);
    });
  });

  describe("events and effect", () => {
    it("records add and remove on the member's current week, once", async () => {
      await add("adminB", "sam", "olga");
      await expect(add("adminB", "sam", "olga")).resolves.toMatchObject({ changed: false });
      await remove("adminB", "sam", "olga");
      await expect(remove("adminB", "sam", "olga")).resolves.toMatchObject({ changed: false });
      expect(await events("sam")).toEqual([
        { action: "approver_added", actor_id: people.adminB, comment: "Olga Optional", week: weekAt(0) },
        { action: "approver_removed", actor_id: people.adminB, comment: "Olga Optional", week: weekAt(0) },
      ]);
    });

    it("an exempt member gets no event and no week", async () => {
      await pool.query(
        "INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)",
        [orgId, people.sam]
      );
      await add("adminB", "sam", "olga");
      expect((await pool.query("SELECT 1 FROM timesheets")).rows).toEqual([]);
    });

    it("applies at once to canApprove and the queue", async () => {
      const inQueue = async () =>
        (await getApprovalQueue(session("olga"), { week: weekAt(-1) })).rows.map(r => r.member.name).sort();
      expect(await canApprove(people.olga, people.sam, orgId)).toBe(false);
      await add("adminB", "sam", "olga");
      expect(await canApprove(people.olga, people.sam, orgId)).toBe(true);
      expect(await inQueue()).toEqual(["Mia Member", "Sam Member"]);
      await remove("adminB", "sam", "olga");
      expect(await canApprove(people.olga, people.sam, orgId)).toBe(false);
      expect(await inQueue()).toEqual(["Mia Member"]);
    });

    it("is off when timesheets are off", async () => {
      await pool.query("UPDATE timesheet_settings SET enabled = FALSE");
      await refused(listManagedApprovers(session("owner")), 404, "TIMESHEETS_NOT_ENABLED");
      await refused(add("owner", "mia", "sam"), 404, "TIMESHEETS_NOT_ENABLED");
    });
  });

  describe("routes", () => {
    const call = async (plan: string, method: string, url: string, body?: unknown) => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        req.user = { ...session("adminB"), plan_name: plan } as unknown as Express.User;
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
        return { status: reply.status, body: (await reply.json()) as { done?: boolean; body?: Record<string, unknown> } };
      } finally {
        server.close();
      }
    };

    it("lists, adds and removes on Business", async () => {
      expect((await call("Business Plan", "GET", `/approvers?teamId=${teamB}`)).status).toBe(200);
      const added = await call("Business Plan", "POST", `/approvers/${people.sam}`, { approverUserId: people.olga });
      expect(added.status).toBe(200);
      expect(await optionalOf("sam")).toEqual(["Olga Optional"]);
      expect((await call("Business Plan", "DELETE", `/approvers/${people.sam}/${people.olga}`)).status).toBe(200);
      expect(await optionalOf("sam")).toEqual([]);
    });

    it("is refused below Business", async () => {
      expect((await call("Pro Plan", "GET", "/approvers")).status).toBe(403);
      expect((await call("Pro Plan", "POST", `/approvers/${people.sam}`, { approverUserId: people.olga })).status).toBe(403);
    });
  });
});
