// Legacy plan checks only apply to cloud deployments; self-hosted grants Business to everyone.
process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
process.env.FRONTEND_URL = "https://app.example.com";

let mockPool: { query: (...args: unknown[]) => unknown; connect: () => unknown } | undefined;
jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: (...args: unknown[]) => (mockPool as NonNullable<typeof mockPool>).query(...args),
    connect: () => (mockPool as NonNullable<typeof mockPool>).connect(),
  },
}));
jest.mock("../shared/paddle-utils");
jest.mock("../shared/email", () => ({ sendEmail: jest.fn(), getEmailConfigurationErrors: jest.fn() }));
jest.mock("../shared/email-templates", () => ({}));
jest.mock("../shared/io", () => ({ IO: { emitToRoom: jest.fn(), emit: jest.fn() } }));

import { randomUUID } from "crypto";
import path from "path";
import { Pool } from "pg";
import NotificationController from "../controllers/notification-controller";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { IPassportSession } from "../interfaces/passport-session";
import { getEmailConfigurationErrors, IEmail, sendEmail } from "../shared/email";
import { IO } from "../shared/io";
import { addDays } from "../shared/task-hours";
import { snapToWeekStart } from "../shared/timesheet-week";
import { formatWeekRange } from "../shared/timesheet-notification-content";
import * as utils from "../shared/utils";
import { SocketEvents } from "../socket.io/events";
import * as auditLog from "../services/audit-log.service";
import { approveTimesheet, bulkApprove, rejectTimesheet, remindMembers, reopenTimesheet } from "../services/timesheets/approvals.service";
import { addOptionalApprover, removeOptionalApprover } from "../services/timesheets/approvers.service";
import { flushTimesheetAudit } from "../services/timesheets/timesheet-audit.service";
import { recallWeek, submitWeek } from "../services/timesheets/submit.service";
import { flushTimesheetEmails } from "../services/timesheets/timesheet-notifications.service";

interface Migration {
  up(pgm: { sql(statement: string): void }): void;
}
const loadMigration = (name: string): Migration =>
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require(path.join(__dirname, "../../database/pg-migrations", name));

// Must point to a disposable database. Application DB_* credentials are never used.
const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;
const H = 3600;

integration("timesheet S10 notifications (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s10_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let teamA: string;
  let teamB: string;
  let taskId: string;
  const roles: Record<string, string> = {};
  const people: Record<string, string> = {};
  const rows: Record<string, string> = {};
  let logError: jest.SpyInstance;

  const id = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0].id as string;
  const session = (who: string): IPassportSession =>
    ({
      id: people[who], organization_id: orgId, team_id: teamA,
      subscription_type: "PADDLE", plan_name: "Business Plan",
    }) as unknown as IPassportSession;
  const todayUtc = new Date().toISOString().slice(0, 10);
  const weekAt = (offset: number, startDay = 1) => addDays(snapToWeekStart(todayUtc, startDay), offset * 7);
  const log = (who: string, day: string, hours: number) =>
    pool.query("INSERT INTO task_work_log (task_id, user_id, time_spent, created_at) VALUES ($1, $2, $3, $4)", [
      taskId, people[who], hours * H, `${day}T10:00:00Z`,
    ]);
  const submit = async (who: string, hours = 40, weekStart = weekAt(-1), note?: string) => {
    for (let day = 0; day < 5; day++) await log(who, addDays(weekStart, day + 1), hours / 5);
    await submitWeek(session(who), weekStart, { note });
    await flushTimesheetEmails();
    return (await rowOf(who, weekStart)) as { id: string; version: number; status: string };
  };
  const rowOf = async (who: string, weekStart = weekAt(-1)) =>
    (await pool.query("SELECT * FROM timesheets WHERE user_id = $1 AND week_start = $2::date", [people[who], weekStart])).rows[0];
  const approve = async (who: string, row: { id: string; version: number }) => {
    const outcome = await approveTimesheet(session(who), row.id, { version: row.version, confirmShort: true });
    await flushTimesheetEmails();
    return outcome;
  };
  const reject = async (who: string, row: { id: string; version: number }, reason = "Friday is missing") => {
    const outcome = await rejectTimesheet(session(who), row.id, { version: row.version, reason });
    await flushTimesheetEmails();
    return outcome;
  };
  const reopen = async (who: string, row: { id: string; version: number }, reason = "Wrong project") => {
    await reopenTimesheet(session(who), row.id, { version: row.version, reason });
    await flushTimesheetEmails();
  };

  const nameOf = (userId: string) => Object.keys(people).find(key => people[key] === userId) as string;
  const bells = async () =>
    (await pool.query("SELECT * FROM user_notifications")).rows.map(row => ({ ...row, who: nameOf(row.user_id) }));
  const belled = async () => (await bells()).map(row => row.who).sort();
  const emails = () => (sendEmail as jest.Mock).mock.calls.map(call => call[0] as IEmail);
  const emailed = () => emails().map(email => email.to![0].split("@")[0]).sort();
  const refreshed = () =>
    (IO.emitToRoom as jest.Mock).mock.calls
      .filter(call => call[1] === SocketEvents.TIMESHEET_UPDATED)
      .map(call => nameOf(String(call[0]).replace("user:", "")))
      .sort();
  const clear = async () => {
    await pool.query("TRUNCATE user_notifications");
    (sendEmail as jest.Mock).mockClear();
    (IO.emitToRoom as jest.Mock).mockClear();
  };
  const mute = (who: string, column: "timesheet_approval_emails" | "timesheet_reminder_emails", teamId = teamA) =>
    pool.query(
      `INSERT INTO notification_settings (user_id, team_id, ${column}) VALUES ($1, $2, FALSE)
       ON CONFLICT (user_id, team_id) DO UPDATE SET ${column} = FALSE`,
      [people[who], teamId]
    );
  const setting = (column: "email_enabled" | "email_on_approve", value: boolean) =>
    pool.query(`UPDATE timesheet_settings SET ${column} = $2 WHERE organization_id = $1`, [orgId, value]);

  async function addPerson(key: string, name: string): Promise<string> {
    people[key] = await id("INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id", [name, `${key}@example.com`]);
    return people[key];
  }
  const join = async (who: string, team: string, role: string, extra: { reportsTo?: string } = {}) =>
    id("INSERT INTO team_members (user_id, team_id, role_id, reports_to_member_id) VALUES ($1, $2, $3, $4) RETURNING id", [
      people[who], team, roles[role], extra.reportsTo ?? null,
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
      CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), name TEXT, avatar_url TEXT, email TEXT, active_team UUID, timezone_id UUID REFERENCES timezones(id));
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
      CREATE TABLE user_notifications (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), message TEXT NOT NULL, user_id UUID NOT NULL,
        team_id UUID NOT NULL, task_id UUID, project_id UUID, comment_id UUID, message_key TEXT, message_params JSONB,
        notification_type_key TEXT, url TEXT);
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
   * Team A: owner, adminA, leadA, mia (reports to leadA). Team B: adminB, leadB, sam (no lead).
   * mia is also in team B and reports to leadB there. olga is her optional approver.
   */
  beforeEach(async () => {
    // restoreMocks in the Jest config drops implementations between tests.
    (sendEmail as jest.Mock).mockReset().mockResolvedValue("message-id");
    (getEmailConfigurationErrors as jest.Mock).mockReset().mockReturnValue([]);
    (IO.emitToRoom as jest.Mock).mockReset();
    logError = jest.spyOn(utils, "log_error").mockImplementation(() => undefined);
    await pool.query(`TRUNCATE organizations, timezones, teams, users, team_members, projects, tasks, task_work_log, task_timers,
      member_time_off, notification_settings, user_notifications, timesheets, timesheet_settings,
      timesheet_member_settings, timesheet_optional_approvers CASCADE`);
    for (const [key, name] of [
      ["owner", "Olive Owner"], ["adminA", "Ana Admin"], ["adminB", "Ben Admin"], ["leadA", "Lee Lead"],
      ["leadB", "Lou Lead"], ["mia", "Mia Member"], ["sam", "Sam Member"], ["olga", "Olga Optional"],
    ]) await addPerson(key, name);
    orgId = await id("INSERT INTO organizations (user_id) VALUES ($1) RETURNING id", [people.owner]);
    teamA = await id("INSERT INTO teams (name, organization_id) VALUES ('Team A', $1) RETURNING id", [orgId]);
    teamB = await id("INSERT INTO teams (name, organization_id) VALUES ('Team B', $1) RETURNING id", [orgId]);
    await join("owner", teamA, "Owner");
    await join("adminA", teamA, "Admin");
    await join("adminB", teamB, "Admin");
    rows.leadA = await join("leadA", teamA, "Team Lead");
    rows.leadB = await join("leadB", teamB, "Team Lead");
    await join("mia", teamA, "Member", { reportsTo: rows.leadA });
    await join("mia", teamB, "Member", { reportsTo: rows.leadB });
    await join("sam", teamB, "Member");
    await join("olga", teamB, "Member");
    await pool.query("INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $3)", [orgId, people.mia, people.olga]);
    const project = await id("INSERT INTO projects (name, color_code, team_id) VALUES ('Proj', '#112233', $1) RETURNING id", [teamA]);
    taskId = await id("INSERT INTO tasks (name, project_id) VALUES ('Build it', $1) RETURNING id", [project]);
    await pool.query("INSERT INTO timesheet_settings (organization_id, enabled, week_start_day) VALUES ($1, TRUE, 1)", [orgId]);
  });

  describe("who is told", () => {
    it("submit: both Team Leads and the optional approver, linked to the drawer", async () => {
      const row = await submit("mia");
      expect(await belled()).toEqual(["leadA", "leadB", "olga"]);
      expect(emailed()).toEqual(["leadA", "leadB", "olga"]);
      for (const bell of await bells()) {
        expect(bell).toMatchObject({
          message_key: "timesheetSubmitted",
          url: `/worklenz/home/my-timesheet?tab=approvals&week=${weekAt(-1)}&open=${row.id}`,
        });
      }
      expect((await bells()).find(b => b.who === "leadA")?.team_id).toBe(teamA);
      expect((await bells()).find(b => b.who === "leadB")?.team_id).toBe(teamB);
      // Screens refetch for the member and everyone who can decide, Owner and Admins included.
      expect(refreshed()).toEqual(["adminA", "adminB", "leadA", "leadB", "mia", "olga", "owner"]);
    });

    it("submit without a Team Lead: the Owner and the Admins of the member's teams", async () => {
      await submit("sam");
      expect(await belled()).toEqual(["adminB", "owner"]);
      expect(emailed()).toEqual(["adminB", "owner"]);
    });

    it("resubmit goes to the same approvers", async () => {
      await reject("leadA", await submit("mia"));
      await clear();
      await submitWeek(session("mia"), weekAt(-1));
      await flushTimesheetEmails();
      expect(await belled()).toEqual(["leadA", "leadB", "olga"]);
      expect((await bells())[0].message_key).toBe("timesheetResubmitted");
    });

    it("approve: the member, linked to their week; an email only when email_on_approve is on", async () => {
      const first = await submit("mia");
      await clear();
      await approve("leadA", first);
      expect(await belled()).toEqual(["mia"]);
      expect((await bells())[0]).toMatchObject({ message_key: "timesheetApproved", url: `/worklenz/home/my-timesheet?week=${weekAt(-1)}` });
      expect(emailed()).toEqual([]);

      await setting("email_on_approve", true);
      const second = await submit("sam");
      await clear();
      await approve("owner", second);
      expect(emailed()).toEqual(["sam"]);
    });

    it("reject: the member, with the reason in the bell and the email", async () => {
      const row = await submit("mia");
      await clear();
      await reject("leadB", row);
      expect(await belled()).toEqual(["mia"]);
      expect((await bells())[0].message_params).toMatchObject({ reason: "Friday is missing", name: "Lou Lead" });
      expect(emails()[0].html).toContain("Friday is missing");
      expect(emails()[0].html).toContain("was rejected by Lou Lead.");
    });

    it("reopen: the member and the other approvers, with the reason; not the person reopening", async () => {
      const row = await submit("mia");
      await approve("leadA", row);
      await clear();
      await reopen("leadA", await rowOf("mia"));
      expect(await belled()).toEqual(["leadB", "mia", "olga"]);
      expect(emailed()).toEqual(["leadB", "mia", "olga"]);
      const all = await bells();
      expect(all.find(b => b.who === "mia")?.url).toBe(`/worklenz/home/my-timesheet?week=${weekAt(-1)}`);
      expect(all.find(b => b.who === "olga")).toMatchObject({
        message_key: "timesheetReopenedForApprover",
        url: `/worklenz/home/my-timesheet?tab=approvals&week=${weekAt(-1)}&open=${row.id}`,
      });
      for (const bell of all) expect(bell.message_params.reason).toBe("Wrong project");
      for (const email of emails()) expect(email.html).toContain("Wrong project");
    });

    it("manual reminder: the member, sent by the approver", async () => {
      await remindMembers(session("leadA"), { week: weekAt(-1), userIds: [people.mia] });
      await flushTimesheetEmails();
      expect(await belled()).toEqual(["mia"]);
      expect(emailed()).toEqual(["mia"]);
      expect(emails()[0].html).toContain("Sent by Lee Lead");
    });

    it("auto-approval: only the member, in-app", async () => {
      await pool.query("DELETE FROM team_members WHERE user_id <> $1", [people.owner]);
      const row = await submit("owner");
      expect(row.status).toBe("approved");
      expect(await belled()).toEqual(["owner"]);
      expect((await bells())[0].message_key).toBe("timesheetAutoApproved");
      expect(emailed()).toEqual([]);
    });

    it("recall: nobody is told, screens still refetch", async () => {
      await submit("mia");
      await clear();
      await recallWeek(session("mia"), weekAt(-1));
      await flushTimesheetEmails();
      expect(await belled()).toEqual([]);
      expect(emailed()).toEqual([]);
      expect(refreshed()).toContain("leadA");
    });
  });

  describe("email settings", () => {
    it("email_enabled off: no emails at all, rejection included; in-app still sent", async () => {
      await setting("email_enabled", false);
      const row = await submit("mia");
      expect(await belled()).toEqual(["leadA", "leadB", "olga"]);
      await reject("leadA", row);
      expect(await belled()).toContain("mia");
      expect(emailed()).toEqual([]);
    });

    it("a muted member gets no reminder or approval email but still the rejection", async () => {
      await setting("email_on_approve", true);
      await mute("mia", "timesheet_approval_emails", teamB);
      await mute("mia", "timesheet_reminder_emails");
      await remindMembers(session("leadA"), { week: weekAt(-2), userIds: [people.mia] });
      await flushTimesheetEmails();
      const row = await submit("mia");
      await clear();
      await reject("leadA", row);
      expect(emailed()).toEqual(["mia"]);

      await submitWeek(session("mia"), weekAt(-1));
      await flushTimesheetEmails();
      await clear();
      await approve("leadA", await rowOf("mia"));
      expect(await belled()).toEqual(["mia"]);
      expect(emailed()).toEqual([]);
    });

    it("a muted approver is left out and the others are not", async () => {
      await mute("leadA", "timesheet_approval_emails");
      await submit("mia");
      expect(emailed()).toEqual(["leadB", "olga"]);
      expect(await belled()).toEqual(["leadA", "leadB", "olga"]);
    });

    it("sends nothing while email is not configured", async () => {
      (getEmailConfigurationErrors as jest.Mock).mockReturnValue(["AWS_REGION is required"]);
      await submit("mia");
      expect(emailed()).toEqual([]);
      expect(await belled()).toEqual(["leadA", "leadB", "olga"]);
    });
  });

  describe("failures", () => {
    const logged = () => logError.mock.calls.map(call => String(call[0]?.message ?? call[0]));

    it.each([
      ["throws", () => (sendEmail as jest.Mock).mockRejectedValue(new Error("SES down"))],
      ["is refused", () => (sendEmail as jest.Mock).mockResolvedValue(null)],
    ])("an email that %s keeps the action and is logged with the timesheet and event", async (_label, broken) => {
      const row = await submit("mia");
      broken();
      await expect(reject("leadA", row)).resolves.toMatchObject({ status: "rejected" });
      expect((await rowOf("mia")).status).toBe("rejected");
      expect(logged().join("\n")).toContain(`timesheet ${row.id}, event rejected`);
    });

    it("a failing bell or socket keeps the action", async () => {
      const row = await submit("mia");
      (IO.emitToRoom as jest.Mock).mockImplementation(() => {
        throw new Error("socket down");
      });
      await expect(approve("leadA", row)).resolves.toMatchObject({ status: "approved" });
      expect((await rowOf("mia")).status).toBe("approved");
      expect(logged().join("\n")).toContain(`timesheet ${row.id}, event approved`);
    });
  });

  describe("the week in the email", () => {
    it.each(["Asia/Colombo", "Pacific/Auckland", "America/Los_Angeles"])("shows Sat to Fri for a member in %s", async zone => {
      await pool.query("UPDATE timesheet_settings SET week_start_day = 6 WHERE organization_id = $1", [orgId]);
      const timezone = await id("INSERT INTO timezones (name) VALUES ($1) RETURNING id", [zone]);
      await pool.query("UPDATE users SET timezone_id = $2 WHERE id = $1", [people.mia, timezone]);
      const weekStart = weekAt(-1, 6);
      const day = (value: string) =>
        new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
          .format(new Date(`${value}T00:00:00Z`))
          .replace(",", "");
      await submit("mia", 40, weekStart);
      const { subject, html } = emails()[0];
      expect(subject).toContain(`${day(weekStart)}`);
      expect(subject).toContain(`– ${day(addDays(weekStart, 6))} `);
      expect(subject).toMatch(/Sat \d+ \w+.* – Fri /);
      expect(html).toContain(`week=${weekStart}`);
    });

    it("adds the hours and the note for a short week", async () => {
      await submit("mia", 30, weekAt(-1), "Sick on Tuesday");
      expect(emails()[0].html).toContain("30 of 40 hrs reported");
      expect(emails()[0].html).toContain("Sick on Tuesday");
    });
  });

  describe("audit log", () => {
    let audit: jest.SpyInstance;
    beforeEach(() => {
      audit = jest.spyOn(auditLog, "logAuditEvent").mockImplementation(() => undefined);
    });
    const entries = async () => {
      await flushTimesheetAudit();
      return audit.mock.calls.map(call => call[0]);
    };
    const week = () => formatWeekRange(weekAt(-1));
    const entry = (who: string, eventType: string, description: string, oldValue: string | null, newValue: string | null) => ({
      organizationId: orgId,
      actor: { userId: people[who], name: "Unknown user" },
      eventType,
      description,
      oldValue,
      newValue,
    });

    it("approve, reject and reopen: actor, member, week, statuses and the reason", async () => {
      const row = await submit("mia");
      await approve("leadA", row);
      await reopen("leadA", await rowOf("mia"), "Wrong project");
      await submitWeek(session("mia"), weekAt(-1));
      await reject("leadB", await rowOf("mia"), "Friday is missing");
      expect(await entries()).toEqual([
        entry("leadA", "timesheet_approved", `Timesheet approved: Mia Member, ${week()}`, "submitted", "approved"),
        entry("leadA", "timesheet_reopened", `Timesheet reopened: Mia Member, ${week()}. Reason: Wrong project`, "approved", "open"),
        entry("leadB", "timesheet_rejected", `Timesheet rejected: Mia Member, ${week()}. Reason: Friday is missing`, "submitted", "rejected"),
      ]);
    });

    it("bulk approve logs one entry per week; a refused one logs nothing", async () => {
      const mia = await submit("mia");
      const sam = await submit("sam");
      await bulkApprove(session("owner"), {
        items: [{ id: mia.id, version: mia.version }, { id: sam.id, version: sam.version + 1 }],
      });
      expect((await entries()).map(e => [e.eventType, e.description])).toEqual([
        ["timesheet_approved", `Timesheet approved: Mia Member, ${week()}`],
      ]);
    });

    it("approver added and removed, once each", async () => {
      await addOptionalApprover(session("owner"), people.sam, people.olga);
      await addOptionalApprover(session("owner"), people.sam, people.olga);
      await removeOptionalApprover(session("owner"), people.sam, people.olga);
      await removeOptionalApprover(session("owner"), people.sam, people.olga);
      expect(await entries()).toEqual([
        entry("owner", "timesheet_approver_added", "Timesheet approver Olga Optional added for Sam Member", null, "Olga Optional"),
        entry("owner", "timesheet_approver_removed", "Timesheet approver Olga Optional removed from Sam Member", "Olga Optional", null),
      ]);
    });

    it("a logging failure leaves the action done", async () => {
      const row = await submit("mia");
      audit.mockImplementation(() => {
        throw new Error("audit down");
      });
      await expect(approve("leadA", row)).resolves.toMatchObject({ status: "approved" });
      await flushTimesheetAudit();
      expect((await rowOf("mia")).status).toBe("approved");
      expect(logError).toHaveBeenCalledWith(expect.objectContaining({ message: "audit down" }));
    });
  });

  describe("the person's email switches", () => {
    const call = async (handler: (req: IWorkLenzRequest, res: IWorkLenzResponse) => Promise<unknown>, who: string, body = {}) => {
      let sent: { body: unknown } | undefined;
      const res = { status: () => res, send: (value: { body: unknown }) => { sent = value; return res; } };
      await handler({ user: { id: people[who], organization_id: orgId }, body } as unknown as IWorkLenzRequest, res as unknown as IWorkLenzResponse);
      return sent?.body;
    };
    const rowsOf = async (who: string) =>
      (await pool.query("SELECT team_id, timesheet_approval_emails AS a, timesheet_reminder_emails AS r FROM notification_settings WHERE user_id = $1", [people[who]])).rows;

    it("writes every one of the person's rows in the organization, and only those", async () => {
      const otherOrg = await id("INSERT INTO organizations (user_id) VALUES ($1) RETURNING id", [people.sam]);
      const otherTeam = await id("INSERT INTO teams (name, organization_id) VALUES ('Elsewhere', $1) RETURNING id", [otherOrg]);
      for (const [who, team] of [["mia", teamA], ["mia", teamB], ["mia", otherTeam], ["sam", teamB]]) {
        await pool.query("INSERT INTO notification_settings (user_id, team_id) VALUES ($1, $2)", [people[who], team]);
      }

      expect(await call(NotificationController.getTimesheetEmailSettings, "mia")).toEqual({ timesheet_approval_emails: true, timesheet_reminder_emails: true });
      expect(await call(NotificationController.updateTimesheetEmailSettings, "mia", { timesheet_approval_emails: false })).toEqual({
        timesheet_approval_emails: false,
        timesheet_reminder_emails: true,
      });

      const mine = await rowsOf("mia");
      for (const row of mine) expect(row).toMatchObject({ a: row.team_id === otherTeam, r: true });
      expect(await rowsOf("sam")).toEqual([{ team_id: teamB, a: true, r: true }]);
    });
  });
});
