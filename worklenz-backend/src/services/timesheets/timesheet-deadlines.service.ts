import db from "../../config/db";
import { teamCanUseFeature } from "../../shared/entitlements/gates";
import { addDays } from "../../shared/task-hours";
import { getApprovalDue, getSubmitDue } from "../../shared/timesheet-approval-rules";
import { getWeekWindow } from "../../shared/timesheet-submit-rules";
import { computeWeekBounds, localDay } from "../../shared/timesheet-week";
import { log_error } from "../../shared/utils";
import { getApprovers } from "./approvers.service";
import { notifyApproverDigest, notifyMemberReminder } from "./notify-hook";
import { getUserWeekHours, isGuestEverywhere, resolveMemberTimezone } from "./week.service";
import { getTimesheetMemberSettings } from "./timesheet-settings.service";

/**
 * Automatic deadline reminders (S11). A reminder goes out when it is due and timesheet_reminder_log has
 * no row for it, so a run missed while the server was down catches up. The row is written before the
 * send: a second run, or a second server, never sends it again.
 */

export interface DeadlineRunCounts {
  organizations: number;
  memberReminders: number;
  approverDigests: number;
  failures: number;
}

interface OrgRun {
  orgId: string;
  remindMembers: boolean;
  remindApprovers: boolean;
  submitOffset: number;
  approvalOffset: number;
  backWeeks: number;
  weekStartDay: number;
  approvalsEnabledAt: Date | null;
}

const ORGS_SQL = `
  SELECT organization_id, auto_remind_members, auto_remind_approvers, submit_deadline_offset_min,
         approval_deadline_offset_min, back_weeks, week_start_day, approvals_enabled_at
    FROM timesheet_settings
   WHERE enabled AND (auto_remind_members OR auto_remind_approvers)
   ORDER BY organization_id`;

// Exempt people and guests are dropped again by the week service, which decides who has a timesheet.
const MEMBERS_SQL = `
  SELECT u.id
    FROM users u
   WHERE (EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id AND t.organization_id = $1
                   WHERE tm.user_id = u.id AND tm.active IS NOT FALSE AND tm.is_guest IS NOT TRUE)
          OR EXISTS (SELECT 1 FROM organizations o WHERE o.id = $1 AND o.user_id = u.id))
     AND NOT EXISTS (SELECT 1 FROM timesheet_member_settings s
                      WHERE s.organization_id = $1 AND s.user_id = u.id AND s.exempt)
   ORDER BY u.id`;

const ROWS_SQL = `
  SELECT user_id, week_start::text AS week_start, status, timezone, period_end
    FROM timesheets
   WHERE organization_id = $1 AND week_start >= $2::date`;

const SENT_MEMBERS_SQL = `
  SELECT recipient_user_id, week_start::text AS week_start
    FROM timesheet_reminder_log
   WHERE organization_id = $1 AND kind = 'member_submission' AND week_start >= $2::date`;

const CLAIM_SQL = `
  INSERT INTO timesheet_reminder_log (organization_id, kind, recipient_user_id, week_start)
  VALUES ($1, $2, $3, $4::date)
  ON CONFLICT (organization_id, kind, recipient_user_id, week_start) DO NOTHING
  RETURNING id`;

const MEMBER_EVENT_SQL = `
  INSERT INTO timesheet_events (timesheet_id, action, metadata, created_at)
  VALUES ($1, 'reminded', '{"source":"auto","recipient":"member"}'::jsonb, clock_timestamp())`;

// Several approvers can be told about one week; its history says so once per submission.
const APPROVERS_EVENT_SQL = `
  INSERT INTO timesheet_events (timesheet_id, action, metadata, created_at)
  SELECT ts.id, 'reminded', '{"source":"auto","recipient":"approvers"}'::jsonb, clock_timestamp()
    FROM timesheets ts
   WHERE ts.id = $1 AND ts.status = 'submitted'
     AND NOT EXISTS (SELECT 1 FROM timesheet_events e
                      WHERE e.timesheet_id = ts.id AND e.action = 'reminded'
                        AND e.metadata->>'recipient' = 'approvers' AND e.created_at >= ts.submitted_at)`;

const WAITING_SQL = `
  SELECT ts.id, ts.user_id, ts.week_start::text AS week_start, u.name
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
   WHERE ts.organization_id = $1 AND ts.status = 'submitted'
   ORDER BY ts.week_start, u.name, ts.id`;

const SENT_DIGESTS_SQL = `
  SELECT week_start::text AS week_start
    FROM timesheet_reminder_log
   WHERE organization_id = $1 AND kind = 'approver_digest' AND recipient_user_id = $2`;

type Client = Awaited<ReturnType<typeof db.connect>>;

async function inTransaction<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const failed = (counts: DeadlineRunCounts, what: string, error: unknown) => {
  counts.failures += 1;
  log_error(new Error(`Timesheet deadlines: ${what} failed: ${error instanceof Error ? error.message : String(error)}`));
};

/** A downgraded organization may still have timesheets switched on. */
async function planAllows(orgId: string): Promise<boolean> {
  const team = (await db.query("SELECT id FROM teams WHERE organization_id = $1 ORDER BY id LIMIT 1", [orgId])).rows[0];
  return teamCanUseFeature(team?.id, "timesheet_approvals");
}

/** Marks the member's week as reminded and returns its timesheet id, or null when there is nothing to send. */
async function claimMemberReminder(org: OrgRun, userId: string, weekStart: string, now: Date): Promise<string | null> {
  return inTransaction(async client => {
    const week = await getUserWeekHours(userId, org.orgId, weekStart, { db: client, createRow: false });
    if (!week.hasTimesheet || week.preApprovals || week.beforeJoining) return null;
    // A week nobody opened has no row yet: the reminder and its history need one.
    const saved = week.timesheet ?? (await openWeek(client, userId, org.orgId, weekStart));
    if (!saved) return null;
    const row = (await client.query("SELECT status FROM timesheets WHERE id = $1 FOR UPDATE", [saved.id])).rows[0];
    if (row?.status !== "open" && row?.status !== "rejected") return null;
    const claim = await client.query(CLAIM_SQL, [org.orgId, "member_submission", userId, weekStart]);
    if (!claim.rows.length) return null;
    // Counts as today's reminder, so an approver cannot send a second one the same day.
    await client.query("UPDATE timesheets SET last_reminded_at = $2, updated_at = now() WHERE id = $1", [saved.id, now]);
    await client.query(MEMBER_EVENT_SQL, [saved.id]);
    return saved.id;
  });
}

async function openWeek(client: Client, userId: string, orgId: string, weekStart: string) {
  const week = await getUserWeekHours(userId, orgId, weekStart, { db: client });
  return week.hasTimesheet ? week.timesheet : null;
}

/**
 * The current week and the back window. Each overdue week is logged on its own; the member gets one
 * message per run listing all of them.
 */
async function remindMembers(org: OrgRun, now: Date, counts: DeadlineRunCounts): Promise<void> {
  // Older than any window, whatever the member's timezone.
  const since = addDays(now.toISOString().slice(0, 10), -7 * (org.backWeeks + 2));
  const members = (await db.query(MEMBERS_SQL, [org.orgId])).rows;
  const rows = (await db.query(ROWS_SQL, [org.orgId, since])).rows;
  const sent = (await db.query(SENT_MEMBERS_SQL, [org.orgId, since])).rows;
  const rowOf = new Map(rows.map(row => [`${row.user_id}|${row.week_start}`, row]));
  const done = new Set(sent.map(row => `${row.recipient_user_id}|${row.week_start}`));

  for (const { id: userId } of members) {
    const reminded: { timesheetId: string; weekStart: string }[] = [];
    try {
      const { timezone } = await resolveMemberTimezone(db, userId, process.env);
      const window = getWeekWindow(localDay(now, timezone), org.weekStartDay, org.backWeeks, 0);
      for (let weekStart = window.earliest; weekStart <= window.currentWeekStart; weekStart = addDays(weekStart, 7)) {
        const key = `${userId}|${weekStart}`;
        const row = rowOf.get(key);
        if (done.has(key) || (row && row.status !== "open" && row.status !== "rejected")) continue;
        // The same deadline as the approver queue: a saved week keeps its own zone and end.
        const periodEnd: Date = row?.period_end ?? computeWeekBounds(weekStart, timezone).periodEnd;
        if (!getSubmitDue(periodEnd, row?.timezone ?? timezone, org.submitOffset).isBefore(now)) continue;
        if (org.approvalsEnabledAt && periodEnd <= org.approvalsEnabledAt) continue;

        const timesheetId = await claimMemberReminder(org, userId, weekStart, now);
        if (timesheetId) reminded.push({ timesheetId, weekStart });
      }
    } catch (error) {
      failed(counts, `member reminder (user ${userId}, organization ${org.orgId})`, error);
    }
    // Weeks already logged are sent even when a later one failed: they are not tried again.
    if (reminded.length) {
      counts.memberReminders += 1;
      await notifyMemberReminder({ userId, organizationId: org.orgId, weeks: reminded });
    }
  }
}

interface WaitingWeek {
  timesheetId: string;
  userId: string;
  memberName: string;
  weekStart: string;
}

/** Every submitted week, under each person who is asked to approve it. */
async function waitingByApprover(orgId: string): Promise<Map<string, WaitingWeek[]>> {
  const waiting = (await db.query(WAITING_SQL, [orgId])).rows;
  const approversOf = new Map<string, string[]>();
  const byApprover = new Map<string, WaitingWeek[]>();

  for (const row of waiting) {
    let approvers = approversOf.get(row.user_id);
    if (!approvers) {
      const hasTimesheet =
        !(await getTimesheetMemberSettings(orgId, row.user_id)).exempt && !(await isGuestEverywhere(db, row.user_id, orgId));
      const found = hasTimesheet ? await getApprovers(row.user_id, orgId) : null;
      // The same people who were told about the submission.
      approvers = found ? Array.from(new Set([...found.mandatory, ...found.optional, ...found.fallback])) : [];
      approversOf.set(row.user_id, approvers);
    }
    const week = { timesheetId: row.id, userId: row.user_id, memberName: row.name || "A team member", weekStart: row.week_start };
    for (const approverId of approvers) byApprover.set(approverId, [...(byApprover.get(approverId) ?? []), week]);
  }
  return byApprover;
}

/**
 * One email per approver listing every week still waiting. It is sent when at least one of those weeks
 * has passed the approval deadline (in the approver's timezone) without a digest for that week.
 */
async function remindApprovers(org: OrgRun, now: Date, counts: DeadlineRunCounts): Promise<void> {
  for (const [approverId, weeks] of await waitingByApprover(org.orgId)) {
    try {
      const { timezone } = await resolveMemberTimezone(db, approverId, process.env);
      const sent = new Set((await db.query(SENT_DIGESTS_SQL, [org.orgId, approverId])).rows.map(row => row.week_start));
      const due = Array.from(new Set(weeks.map(week => week.weekStart))).filter(
        weekStart => !sent.has(weekStart) && getApprovalDue(weekStart, timezone, org.approvalOffset).isBefore(now)
      );
      if (!due.length) continue;

      const claimed = await inTransaction(async client => {
        const starts = new Set<string>();
        for (const weekStart of due) {
          const claim = await client.query(CLAIM_SQL, [org.orgId, "approver_digest", approverId, weekStart]);
          if (claim.rows.length) starts.add(weekStart);
        }
        for (const week of weeks) {
          if (starts.has(week.weekStart)) await client.query(APPROVERS_EVENT_SQL, [week.timesheetId]);
        }
        return starts.size > 0;
      });
      if (!claimed) continue;
      counts.approverDigests += 1;
      await notifyApproverDigest({ approverId, organizationId: org.orgId, weeks });
    } catch (error) {
      failed(counts, `approver digest (user ${approverId}, organization ${org.orgId})`, error);
    }
  }
}

/** Never throws: one organization's failure does not stop the others. */
export async function runTimesheetDeadlines(now: Date = new Date()): Promise<DeadlineRunCounts> {
  const counts: DeadlineRunCounts = { organizations: 0, memberReminders: 0, approverDigests: 0, failures: 0 };
  let rows: Record<string, any>[] = [];
  try {
    rows = (await db.query(ORGS_SQL)).rows;
  } catch (error) {
    failed(counts, "reading the organizations", error);
  }

  for (const row of rows) {
    const org: OrgRun = {
      orgId: row.organization_id,
      remindMembers: row.auto_remind_members === true,
      remindApprovers: row.auto_remind_approvers === true,
      submitOffset: Number(row.submit_deadline_offset_min),
      approvalOffset: Number(row.approval_deadline_offset_min),
      backWeeks: Number(row.back_weeks),
      weekStartDay: Number(row.week_start_day),
      approvalsEnabledAt: row.approvals_enabled_at ?? null,
    };
    try {
      if (!(await planAllows(org.orgId))) continue;
      counts.organizations += 1;
      if (org.remindMembers) await remindMembers(org, now, counts);
      if (org.remindApprovers) await remindApprovers(org, now, counts);
    } catch (error) {
      failed(counts, `organization ${org.orgId}`, error);
    }
  }
  return counts;
}
