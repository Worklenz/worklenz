// Legacy plan checks only apply to cloud deployments; self-hosted grants Business to everyone.
process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
process.env.FRONTEND_URL = "https://app.example.com";
delete process.env.TIMESHEET_DEFAULT_TZ;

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
import { onTimesheetDeadlinesTick } from "../cron_jobs/timesheet-deadlines-job";
import { IPassportSession } from "../interfaces/passport-session";
import { getEmailConfigurationErrors, IEmail, sendEmail } from "../shared/email";
import { checkTeamSubscriptionStatus } from "../shared/paddle-utils";
import * as utils from "../shared/utils";
import { getApprovalQueue } from "../services/timesheets/approvals-queue.service";
import { getMyWeek } from "../services/timesheets/my-week.service";
import { runTimesheetDeadlines } from "../services/timesheets/timesheet-deadlines.service";
import { flushTimesheetEmails } from "../services/timesheets/timesheet-notifications.service";
import { computeWeekBounds } from "../shared/timesheet-week";

interface Migration {
  up(pgm: { sql(statement: string): void }): void;
  down(pgm: { sql(statement: string): void }): void;
}
const loadMigration = (name: string): Migration =>
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require(path.join(__dirname, "../../database/pg-migrations", name));
const statementsOf = (name: string, direction: "up" | "down"): string[] => {
  const statements: string[] = [];
  loadMigration(name)[direction]({ sql: statement => { statements.push(statement); } });
  return statements;
};
const LOG_MIGRATION = "1796700008000_timesheet_reminder_log_org";

// Must point to a disposable database. Application DB_* credentials are never used.
const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;

// Weeks start on Monday. Submission is due at 23:59 on Sunday, approval at 23:59 on the Wednesday after.
const WEEK_1 = "2026-03-02";
const WEEK_2 = "2026-03-09";
const AFTER_SUBMIT_1 = new Date("2026-03-09T01:00:00Z");
const AFTER_APPROVAL_1 = new Date("2026-03-12T01:00:00Z");
const AFTER_APPROVAL_2 = new Date("2026-03-19T01:00:00Z");

integration("timesheet S11 deadline job (database)", () => {
  jest.setTimeout(90000);
  const schema = `ts_s11_${randomUUID().replace(/-/g, "")}`;
  let admin: Pool;
  let pool: Pool;
  let orgId: string;
  let teamA: string;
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
  const nameOf = (userId: string) => Object.keys(people).find(key => people[key] === userId) as string;

  async function addPerson(key: string, name: string): Promise<string> {
    people[key] = await id("INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id", [name, `${key}@example.com`]);
    return people[key];
  }
  const join = async (who: string, team: string, role: string, reportsTo?: string) =>
    id("INSERT INTO team_members (user_id, team_id, role_id, reports_to_member_id) VALUES ($1, $2, $3, $4) RETURNING id", [
      people[who], team, roles[role], reportsTo ?? null,
    ]);

  /** An organization with its own team, on from the first week of March. */
  async function addOrg(ownerKey: string) {
    const org = await id("INSERT INTO organizations (user_id) VALUES ($1) RETURNING id", [people[ownerKey]]);
    const team = await id("INSERT INTO teams (name, organization_id) VALUES ('Team', $1) RETURNING id", [org]);
    await join(ownerKey, team, "Owner");
    await pool.query(
      `INSERT INTO timesheet_settings (organization_id, enabled, week_start_day, approvals_enabled_at)
       VALUES ($1, TRUE, 1, '2026-03-02T00:00:00Z')`,
      [org]
    );
    return { org, team };
  }

  const setting = (column: string, value: unknown) =>
    pool.query(`UPDATE timesheet_settings SET ${column} = $2 WHERE organization_id = $1`, [orgId, value]);
  const inZone = async (who: string, zone: string) => {
    const zoneId = await id("INSERT INTO timezones (name) VALUES ($1) RETURNING id", [zone]);
    await pool.query("UPDATE users SET timezone_id = $2 WHERE id = $1", [people[who], zoneId]);
  };
  const week = (who: string, weekStart: string, status: string, org = orgId) => {
    const bounds = computeWeekBounds(weekStart, "UTC");
    return id(
      `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status, submitted_at)
       VALUES ($1, $2, $3::date, 'UTC', $4, $5, $6::text::timesheet_status, CASE WHEN $6::text = 'open' THEN NULL ELSE $5::timestamptz END) RETURNING id`,
      [people[who], org, weekStart, bounds.periodStart, bounds.periodEnd, status]
    );
  };

  const run = async (now: Date) => {
    const counts = await runTimesheetDeadlines(now);
    await flushTimesheetEmails();
    return counts;
  };
  const emails = () => (sendEmail as jest.Mock).mock.calls.map(call => call[0] as IEmail);
  const emailsTo = (who: string) => emails().filter(email => email.to![0] === `${who}@example.com`);
  const emailed = () => emails().map(email => email.to![0].split("@")[0]).sort();
  const bells = async () =>
    (await pool.query("SELECT * FROM user_notifications")).rows.map(row => ({ ...row, who: nameOf(row.user_id) }));
  const belled = async () => (await bells()).map(row => row.who).sort();
  const reminders = async (kind: string) =>
    (await pool.query("SELECT recipient_user_id, week_start::text AS week_start FROM timesheet_reminder_log WHERE kind = $1", [kind])).rows
      .map(row => `${nameOf(row.recipient_user_id)} ${row.week_start}`)
      .sort();
  const eventsOf = async (timesheetId: string) =>
    (await pool.query("SELECT action, actor_id, metadata FROM timesheet_events WHERE timesheet_id = $1", [timesheetId])).rows;
  const clear = async () => {
    await pool.query("TRUNCATE user_notifications");
    (sendEmail as jest.Mock).mockClear();
  };
  /** Only the digest is under test: nobody is chased to submit. */
  const digestsOnly = () => setting("auto_remind_members", false);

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
    for (const name of [
      "1796700004000_timesheet_approvals_schema",
      "1796700005000_timesheet_events_resubmitted",
      "1796700006000_timesheet_events_metadata",
      "1796700007000_timesheet_email_on_approve",
      LOG_MIGRATION,
    ]) for (const sql of statementsOf(name, "up")) await pool.query(sql);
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

  /** Lee leads Mia and Nia. Sam has no lead, so the Owner approves Sam's week. */
  beforeEach(async () => {
    // restoreMocks in the Jest config drops implementations between tests.
    (sendEmail as jest.Mock).mockReset().mockResolvedValue("message-id");
    (getEmailConfigurationErrors as jest.Mock).mockReset().mockReturnValue([]);
    (checkTeamSubscriptionStatus as jest.Mock).mockReset().mockResolvedValue({ subscription_type: "PADDLE", plan_name: "Business Plan" });
    logError = jest.spyOn(utils, "log_error").mockImplementation(() => undefined);
    jest.spyOn(console, "info").mockImplementation(() => undefined);
    await pool.query(`TRUNCATE organizations, timezones, teams, users, team_members, projects, tasks, task_work_log, task_timers,
      member_time_off, notification_settings, user_notifications, timesheets, timesheet_settings,
      timesheet_member_settings, timesheet_optional_approvers, timesheet_reminder_log CASCADE`);
    for (const [key, name] of [
      ["owner", "Olive Owner"], ["lead", "Lee Lead"], ["mia", "Mia Member"], ["nia", "Nia Member"], ["sam", "Sam Member"],
    ]) await addPerson(key, name);
    ({ org: orgId, team: teamA } = await addOrg("owner"));
    rows.lead = await join("lead", teamA, "Team Lead");
    await join("mia", teamA, "Member", rows.lead);
    await join("nia", teamA, "Member", rows.lead);
    await join("sam", teamA, "Member");
  });

  describe("member reminder", () => {
    const everyone = ["lead", "mia", "nia", "owner", "sam"];

    it("reminds in the app and by email, records an event and counts as today's reminder", async () => {
      expect(await run(AFTER_SUBMIT_1)).toEqual({ organizations: 1, memberReminders: 5, approverDigests: 0, failures: 0 });
      expect(emailed()).toEqual(everyone);
      expect(await belled()).toEqual(everyone);
      const [email] = emailsTo("mia");
      expect(email.subject).toBe("A reminder to submit your timesheet (Mon 2 Mar – Sun 8 Mar 2026)");
      expect(email.html).toContain("is still pending submission. Please submit it immediately.");
      expect(email.html).not.toContain("Sent by");
      expect((await bells()).find(b => b.who === "mia")).toMatchObject({
        message_key: "timesheetReminderAuto",
        url: `/worklenz/home/my-timesheet?week=${WEEK_1}`,
      });
      const row = (await pool.query("SELECT id, last_reminded_at FROM timesheets WHERE user_id = $1", [people.mia])).rows[0];
      expect(row.last_reminded_at).toEqual(AFTER_SUBMIT_1);
      expect(await eventsOf(row.id)).toEqual([{ action: "reminded", actor_id: null, metadata: { source: "auto", recipient: "member" } }]);
      const mine = await getMyWeek(session("mia"), WEEK_1, pool, AFTER_SUBMIT_1);
      expect(mine.events).toEqual([expect.objectContaining({ action: "reminded", auto: true, recipient: "member", actorName: null })]);
    });

    it("uses the member's own deadline: Colombo is due before UTC, UTC-8 after", async () => {
      await inZone("mia", "Asia/Colombo");
      await inZone("nia", "Etc/GMT+8");
      // At UTC-8 the last week of February ends after midnight UTC on 2 March; keep it out of this test.
      await setting("approvals_enabled_at", "2026-03-02T12:00:00Z");
      // 23:59 Sunday is 18:29 UTC in Colombo, 23:59 UTC in UTC and 07:59 UTC on Monday at UTC-8.
      await run(new Date("2026-03-08T18:00:00Z"));
      expect(emailed()).toEqual([]);
      await run(new Date("2026-03-08T19:00:00Z"));
      expect(emailed()).toEqual(["mia"]);
      await clear();
      await run(new Date("2026-03-09T01:00:00Z"));
      expect(emailed()).toEqual(["lead", "owner", "sam"]);
      await clear();
      await run(new Date("2026-03-09T08:00:00Z"));
      expect(emailed()).toEqual(["nia"]);
    });

    it("catches up after missed runs, once per week, and a second run sends nothing", async () => {
      const late = new Date("2026-03-17T10:00:00Z");
      expect((await run(late)).memberReminders).toBe(5);
      expect(emailsTo("mia")).toHaveLength(1);
      expect((await reminders("member_submission")).filter(r => r.startsWith("mia"))).toEqual([`mia ${WEEK_1}`, `mia ${WEEK_2}`]);
      await clear();
      expect((await run(new Date("2026-03-17T10:15:00Z"))).memberReminders).toBe(0);
      expect(emailed()).toEqual([]);
      expect(await belled()).toEqual([]);
    });

    it("lists three overdue weeks in one email and one bell, logged and recorded week by week", async () => {
      const late = new Date("2026-03-24T10:00:00Z");
      expect((await run(late)).memberReminders).toBe(5);
      expect(emailsTo("mia")).toHaveLength(1);
      const [email] = emailsTo("mia");
      expect(email.subject).toBe("A reminder to submit your timesheets (3 weeks)");
      expect(email.html).toContain("Please submit them immediately.");
      for (const range of ["Mon 2 Mar – Sun 8 Mar 2026", "Mon 9 Mar – Sun 15 Mar 2026", "Mon 16 Mar – Sun 22 Mar 2026"]) {
        expect(email.html).toContain(`<li>${range}</li>`);
      }
      const mine = (await bells()).filter(bell => bell.who === "mia");
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ message_key: "timesheetReminderAutoMany", url: `/worklenz/home/my-timesheet?week=${WEEK_1}` });
      expect((await reminders("member_submission")).filter(r => r.startsWith("mia"))).toHaveLength(3);
      const weeks = (await pool.query("SELECT id FROM timesheets WHERE user_id = $1", [people.mia])).rows;
      expect(weeks).toHaveLength(3);
      for (const row of weeks) expect(await eventsOf(row.id)).toHaveLength(1);
      await clear();
      expect((await run(new Date("2026-03-24T10:15:00Z"))).memberReminders).toBe(0);
      expect(emailed()).toEqual([]);
      expect(await belled()).toEqual([]);
    });

    it("sends nothing for weeks that ended before the member joined", async () => {
      // Mia joined in the week of 9 March. An older membership that is no longer active does not count.
      await pool.query(
        "INSERT INTO team_members (user_id, team_id, role_id, active, created_at) VALUES ($1, $2, $3, FALSE, '2025-01-01T00:00:00Z')",
        [people.mia, teamA, roles.Member]
      );
      await pool.query("UPDATE team_members SET created_at = '2026-03-11T09:00:00Z' WHERE user_id = $1", [people.mia]);
      await run(new Date("2026-03-17T10:00:00Z"));
      expect((await reminders("member_submission")).filter(r => r.startsWith("mia"))).toEqual([`mia ${WEEK_2}`]);
      expect((await pool.query("SELECT week_start::text AS w FROM timesheets WHERE user_id = $1", [people.mia])).rows).toEqual([{ w: WEEK_2 }]);
      expect((await reminders("member_submission")).filter(r => r.startsWith("nia"))).toHaveLength(2);
    });

    it("the queue does not list a member for a week that ended before they joined, unless it was submitted", async () => {
      await pool.query("UPDATE team_members SET created_at = '2026-03-11T09:00:00Z' WHERE user_id IN ($1, $2)", [people.mia, people.nia]);
      await week("nia", WEEK_1, "approved");
      const listed = async (weekStart: string) =>
        (await getApprovalQueue(session("lead"), { week: weekStart }, pool, new Date("2026-03-17T10:00:00Z"))).rows.map(row => nameOf(row.member.id)).sort();
      expect(await listed(WEEK_1)).toEqual(["nia"]);
      expect(await listed(WEEK_2)).toEqual(["mia", "nia"]);
      const mine = await getMyWeek(session("mia"), WEEK_1, pool, new Date("2026-03-17T10:00:00Z"));
      expect(mine).toMatchObject({ beforeJoining: true, timesheetId: null, overdue: false });
    });

    it("logs a refused email with the timesheets and the kind", async () => {
      (sendEmail as jest.Mock).mockResolvedValue(null);
      await run(new Date("2026-03-17T10:00:00Z"));
      const ids = (await pool.query("SELECT id FROM timesheets WHERE user_id = $1 ORDER BY week_start", [people.mia])).rows.map(r => r.id);
      const logged = logError.mock.calls.map(call => String(call[0]?.message));
      expect(logged).toContainEqual(expect.stringContaining(`Timesheet email failed (timesheet ${ids.join(", ")}, kind reminder`));
    });

    it("skips submitted and approved weeks, and reminds for a rejected one", async () => {
      await week("mia", WEEK_1, "submitted");
      await week("nia", WEEK_1, "approved");
      await week("sam", WEEK_1, "rejected");
      await setting("auto_remind_approvers", false);
      await run(AFTER_SUBMIT_1);
      expect(emailed()).toEqual(["lead", "owner", "sam"]);
    });

    it("skips exempt people, guests and weeks before approvals started", async () => {
      await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, people.mia]);
      await pool.query("UPDATE team_members SET is_guest = TRUE WHERE user_id = $1", [people.nia]);
      // Three weeks of back window reach into February, before approvals were on.
      await run(AFTER_SUBMIT_1);
      expect(await reminders("member_submission")).toEqual([`lead ${WEEK_1}`, `owner ${WEEK_1}`, `sam ${WEEK_1}`]);
    });

    it("sends nothing with approvals off, both switches off, or a plan without approvals", async () => {
      await setting("enabled", false);
      await run(AFTER_SUBMIT_1);
      await setting("enabled", true);
      await setting("auto_remind_members", false);
      await setting("auto_remind_approvers", false);
      await week("mia", WEEK_1, "submitted");
      await run(AFTER_APPROVAL_1);
      await setting("auto_remind_members", true);
      await setting("auto_remind_approvers", true);
      (checkTeamSubscriptionStatus as jest.Mock).mockResolvedValue({ subscription_type: "PADDLE", plan_name: "Pro Plan" });
      expect((await run(AFTER_APPROVAL_1)).organizations).toBe(0);
      expect(emailed()).toEqual([]);
      expect(await belled()).toEqual([]);
    });

    it("a mute or the organization's email switch stops the email, not the bell", async () => {
      await pool.query(
        "INSERT INTO notification_settings (user_id, team_id, timesheet_reminder_emails) VALUES ($1, $2, FALSE)",
        [people.mia, teamA]
      );
      await run(AFTER_SUBMIT_1);
      expect(emailed()).toEqual(["lead", "nia", "owner", "sam"]);
      expect(await belled()).toEqual(everyone);
      await clear();
      await setting("email_enabled", false);
      await run(new Date("2026-03-16T01:00:00Z"));
      expect(emailed()).toEqual([]);
      expect(await belled()).toEqual(everyone);
    });

    it("matches the queue's overdue flag", async () => {
      const overdue = async (now: Date) =>
        (await getApprovalQueue(session("lead"), { week: WEEK_1 }, pool, now)).rows.filter(row => row.overdue).map(row => nameOf(row.member.id)).sort();
      await setting("auto_remind_approvers", false);
      for (const now of [new Date("2026-03-08T23:00:00Z"), AFTER_SUBMIT_1]) {
        await clear();
        await pool.query("TRUNCATE timesheet_reminder_log");
        await run(now);
        expect(emailed().filter(who => who === "mia" || who === "nia")).toEqual(await overdue(now));
      }
    });
  });

  describe("approver digest", () => {
    let miaWeek: string;
    beforeEach(async () => {
      await digestsOnly();
      miaWeek = await week("mia", WEEK_1, "submitted");
      await week("nia", WEEK_1, "submitted");
      await week("sam", WEEK_1, "submitted");
    });

    it("waits for the approval deadline in the approver's timezone", async () => {
      await inZone("lead", "Asia/Colombo");
      await run(new Date("2026-03-11T18:00:00Z"));
      expect(emailed()).toEqual([]);
      await run(new Date("2026-03-11T19:00:00Z"));
      expect(emailed()).toEqual(["lead"]);
      await run(AFTER_APPROVAL_1);
      expect(emailed()).toEqual(["lead", "owner"]);
    });

    it("sends each approver one email listing their members, and only once", async () => {
      expect((await run(AFTER_APPROVAL_1)).approverDigests).toBe(2);
      expect(emailed()).toEqual(["lead", "owner"]);
      const [digest] = emailsTo("lead");
      expect(digest.subject).toBe("2 timesheets waiting for your review");
      expect(digest.html).toContain("You have 2 timesheets waiting for your review. Please take a moment to approve or reject them");
      expect(digest.html).toContain("Mia Member's weekly timesheet for Mon 2 Mar – Sun 8 Mar 2026");
      expect(digest.html).toContain("Nia Member's weekly timesheet");
      expect(digest.html).not.toContain("Sam Member");
      expect(emailsTo("owner")[0].subject).toBe("1 timesheet waiting for your review");
      expect((await bells()).find(b => b.who === "lead")).toMatchObject({
        message_key: "timesheetApproverDigest",
        message_params: { total: "2" },
        url: `/worklenz/home/my-timesheet?tab=approvals&week=${WEEK_1}`,
      });
      await clear();
      expect((await run(new Date("2026-03-12T01:15:00Z"))).approverDigests).toBe(0);
      expect(emailed()).toEqual([]);
    });

    it("writes one 'approvers reminded' event per week, seen by the member", async () => {
      // Two people approve Mia's week.
      await pool.query("INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id) VALUES ($1, $2, $3)", [orgId, people.mia, people.sam]);
      await run(AFTER_APPROVAL_1);
      expect(await eventsOf(miaWeek)).toEqual([{ action: "reminded", actor_id: null, metadata: { source: "auto", recipient: "approvers" } }]);
      const mine = await getMyWeek(session("mia"), WEEK_1, pool, AFTER_APPROVAL_1);
      expect(mine.events).toEqual([expect.objectContaining({ auto: true, recipient: "approvers" })]);
    });

    it("a later week past its deadline sends a new digest with everything still waiting", async () => {
      await run(AFTER_APPROVAL_1);
      await clear();
      const later = await week("mia", WEEK_2, "submitted");
      expect((await run(new Date("2026-03-18T12:00:00Z"))).approverDigests).toBe(0);
      await run(AFTER_APPROVAL_2);
      expect(emailed()).toEqual(["lead"]);
      expect(emails()[0].subject).toBe("3 timesheets waiting for your review");
      expect(await eventsOf(later)).toHaveLength(1);
      expect(await eventsOf(miaWeek)).toHaveLength(1);
    });

    it("logs a refused digest with the timesheets and the kind", async () => {
      (sendEmail as jest.Mock).mockResolvedValue(null);
      await run(AFTER_APPROVAL_1);
      const logged = logError.mock.calls.map(call => String(call[0]?.message));
      expect(logged).toContainEqual(expect.stringMatching(new RegExp(`Timesheet email failed \\(timesheet .*${miaWeek}.*, kind approver_digest`)));
    });

    it("skips exempt members and guests; a muted approver gets the bell only", async () => {
      await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)", [orgId, people.mia]);
      await pool.query("UPDATE team_members SET is_guest = TRUE WHERE user_id = $1", [people.sam]);
      await pool.query(
        "INSERT INTO notification_settings (user_id, team_id, timesheet_reminder_emails) VALUES ($1, $2, FALSE)",
        [people.lead, teamA]
      );
      await run(AFTER_APPROVAL_1);
      expect(emailed()).toEqual([]);
      expect(await belled()).toEqual(["lead"]);
      expect((await bells())[0].message_key).toBe("timesheetApproverDigestOne");
    });
  });

  describe("across organizations and runs", () => {
    it("a person in two organizations gets both reminders", async () => {
      await addPerson("other", "Otto Other");
      const second = await addOrg("other");
      await join("mia", second.team, "Member");
      await run(AFTER_SUBMIT_1);
      expect(emailsTo("mia")).toHaveLength(2);
      expect((await reminders("member_submission")).filter(r => r.startsWith("mia"))).toHaveLength(2);
    });

    it("one organization's failure does not stop the others, and the run does not throw", async () => {
      await addPerson("other", "Otto Other");
      const second = await addOrg("other");
      (checkTeamSubscriptionStatus as jest.Mock).mockImplementation(async (teamId: string) => {
        if (teamId === teamA) throw new Error("billing is down");
        return { subscription_type: "PADDLE", plan_name: "Business Plan" };
      });
      expect(second.org).not.toBe(orgId);
      expect(await run(AFTER_SUBMIT_1)).toEqual({ organizations: 1, memberReminders: 1, approverDigests: 0, failures: 1 });
      expect(emailed()).toEqual(["other"]);
      expect(logError).toHaveBeenCalled();
    });

    it("does nothing while another server holds the lock", async () => {
      const holder = await pool.connect();
      try {
        await holder.query("SELECT pg_advisory_lock(hashtext('worklenz-timesheet-deadlines'))");
        await onTimesheetDeadlinesTick(AFTER_SUBMIT_1);
        await flushTimesheetEmails();
        expect(emailed()).toEqual([]);
      } finally {
        await holder.query("SELECT pg_advisory_unlock(hashtext('worklenz-timesheet-deadlines'))");
        holder.release();
      }
      await onTimesheetDeadlinesTick(AFTER_SUBMIT_1);
      await flushTimesheetEmails();
      expect(emailed()).toHaveLength(5);
    });

    it("two runs at once send once", async () => {
      await Promise.all([onTimesheetDeadlinesTick(AFTER_SUBMIT_1), onTimesheetDeadlinesTick(AFTER_SUBMIT_1)]);
      await flushTimesheetEmails();
      expect(emailed()).toEqual(["lead", "mia", "nia", "owner", "sam"]);
    });

    it("sends once even without the lock: the log is the guard", async () => {
      await Promise.all([runTimesheetDeadlines(AFTER_SUBMIT_1), runTimesheetDeadlines(AFTER_SUBMIT_1)]);
      await flushTimesheetEmails();
      expect(emailed()).toEqual(["lead", "mia", "nia", "owner", "sam"]);
    });
  });

  it("the reminder log migration is reversible", async () => {
    const insert = (org: string) =>
      pool.query(
        "INSERT INTO timesheet_reminder_log (organization_id, kind, recipient_user_id, week_start) VALUES ($1, 'member_submission', $2, $3::date)",
        [org, people.mia, WEEK_1]
      );
    await addPerson("other", "Otto Other");
    const second = await addOrg("other");
    await insert(orgId);
    await insert(second.org);
    for (const sql of statementsOf(LOG_MIGRATION, "down")) await pool.query(sql);
    expect(await reminders("member_submission")).toHaveLength(1);
    await expect(insert(second.org)).rejects.toThrow(/timesheet_reminder_log_unique/);
    for (const sql of statementsOf(LOG_MIGRATION, "up")) await pool.query(sql);
    await insert(second.org);
    expect(await reminders("member_submission")).toHaveLength(2);
  });
});
