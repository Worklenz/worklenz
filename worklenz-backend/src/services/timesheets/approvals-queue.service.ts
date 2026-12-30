import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { getSubmitDue, missingSeconds } from "../../shared/timesheet-approval-rules";
import { addDays } from "../../shared/task-hours";
import { localDay } from "../../shared/timesheet-week";
import { TimesheetStatus } from "../../shared/timesheet-week.types";
import { isValidUuid } from "../../shared/validation-helpers";
import { canApprove, isApproverOfAnyone, isOwnerOrAdminInOrg, listApprovableMembers } from "./approvers.service";
import {
  loadApprovers,
  loadEvents,
  loadGrid,
  resolveRequestedWeek,
  toDecision,
  toEvents,
  toWeekDays,
  approvedTotals,
} from "./my-week.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { getTimesheetSettings, getTimesheetWindowSettings, Queryable } from "./timesheet-settings.service";
import { getUserWeekHours, resolveMemberTimezone } from "./week.service";

/** The approver's read side (S6): the queue of a week and one week's detail. Neither creates a row. */

const STATUSES: TimesheetStatus[] = ["open", "submitted", "approved", "rejected"];

/** Members whose numbers are worked out at once. Each one costs several queries. */
const QUEUE_CONCURRENCY = 5;

export async function assertTimesheetsOn(orgId: string, client: Queryable = db): Promise<void> {
  if (!(await getTimesheetSettings(orgId, client)).enabled) throw timesheetsNotEnabled("disabled");
}

export const timesheetNotFound = (): TimesheetApiError =>
  new TimesheetApiError(404, "TIMESHEET_NOT_FOUND", "This timesheet does not exist.");

export const notApprover = (): TimesheetApiError =>
  new TimesheetApiError(403, "NOT_APPROVER", "You cannot approve this person's timesheet.");

/** How far back an Owner or Admin may look. Everyone else keeps the back window. */
export const ADMIN_BACK_WEEKS = 52;

/**
 * The week the approver views and reminds about, up to the current one, in the caller's timezone. Forward
 * weeks are 400. `backEarliest` is the start of the ordinary back window, whoever is asking.
 */
export async function resolveApprovalWeek(userId: string, orgId: string, week: string | undefined, client: Queryable = db, now = new Date()) {
  const minBackWeeks = (await isOwnerOrAdminInOrg(userId, orgId, client)) ? ADMIN_BACK_WEEKS : 0;
  const resolved = await resolveRequestedWeek({ userId, orgId }, week, client, now, { minBackWeeks });
  if (resolved.weekStart > resolved.window.currentWeekStart) {
    throw new TimesheetApiError(400, "WEEK_OUT_OF_RANGE", "Approvals cover past weeks and the current week.", {
      earliest: resolved.window.earliest,
      latest: resolved.window.currentWeekStart,
    });
  }
  const { backWeeks } = await getTimesheetWindowSettings(orgId, client);
  return { ...resolved, backEarliest: addDays(resolved.window.currentWeekStart, -7 * backWeeks) };
}

const WEEK_ROWS_SQL = `
  SELECT ts.id, ts.user_id, ts.status, ts.version, ts.required_seconds, ts.reported_seconds, ts.submitted_at,
         ts.decided_at, ts.decided_by, ts.rejection_reason, ts.last_reminded_at,
         d.name AS decided_by_name, d.avatar_url AS decided_by_avatar,
         (SELECT e.action FROM timesheet_events e
           WHERE e.timesheet_id = ts.id AND e.action IN ('approved', 'rejected', 'auto_approved')
           ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS decision_action,
         EXISTS (SELECT 1 FROM timesheet_events e
                  WHERE e.timesheet_id = ts.id AND e.action IN ('submitted', 'resubmitted')) AS ever_submitted
    FROM timesheets ts
    LEFT JOIN users d ON d.id = ts.decided_by
   WHERE ts.organization_id = $1 AND ts.week_start = $2::date AND ts.user_id = ANY($3::uuid[])`;

const TEAMS_SQL = `
  SELECT DISTINCT t.id, t.name
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $1
   WHERE tm.user_id = ANY($2::uuid[]) AND tm.active IS NOT FALSE
   ORDER BY t.name, t.id`;

/** The same once-a-day rule as remind: by the member's calendar. */
async function wasRemindedToday(client: Queryable, userId: string, last: Date | null | undefined, now: Date): Promise<boolean> {
  if (!last) return false;
  const { timezone } = await resolveMemberTimezone(client, userId, process.env);
  return localDay(last, timezone) === localDay(now, timezone);
}

const PENDING_SQL = `
  SELECT COUNT(*)::int AS count FROM timesheets ts
   WHERE ts.organization_id = $1 AND ts.status = 'submitted' AND ts.user_id = ANY($2::uuid[])
     AND ts.week_start BETWEEN $3::date AND $4::date
     AND NOT EXISTS (SELECT 1 FROM timesheet_member_settings s
                      WHERE s.organization_id = ts.organization_id AND s.user_id = ts.user_id AND s.exempt)`;

async function assertApproverOfSomeone(userId: string, orgId: string, client: Queryable): Promise<void> {
  if (!(await isApproverOfAnyone(userId, orgId, client))) {
    throw new TimesheetApiError(403, "NOT_APPROVER", "You do not approve anyone's timesheet.");
  }
}

/** GET /approvals/pending-count. Submitted weeks waiting for this person across the back window. */
export async function getPendingCount(user: IPassportSession, client: Queryable = db, now = new Date()) {
  const userId = user.id as string;
  const orgId = user.organization_id as string;
  await assertTimesheetsOn(orgId, client);
  await assertApproverOfSomeone(userId, orgId, client);
  const { window, backEarliest } = await resolveApprovalWeek(userId, orgId, undefined, client, now);
  const members = await listApprovableMembers(userId, orgId, null, client);
  const result = await client.query(PENDING_SQL, [orgId, members.map(m => m.id), backEarliest, window.currentWeekStart]);
  return { count: Number(result.rows[0]?.count ?? 0) };
}

async function mapInBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  }
  return out;
}

export interface QueueQuery {
  week?: string;
  status?: string;
  teamId?: string;
}

/** GET /approvals. One row per member the caller can approve, with or without a timesheets row. */
export async function getApprovalQueue(user: IPassportSession, query: QueueQuery = {}, client: Queryable = db, now = new Date()) {
  const userId = user.id as string;
  const orgId = user.organization_id as string;
  await assertTimesheetsOn(orgId, client);
  if (query.status && !STATUSES.includes(query.status as TimesheetStatus)) {
    throw new TimesheetApiError(400, "INVALID_STATUS", `status must be one of ${STATUSES.join(", ")}.`);
  }
  if (query.teamId && !isValidUuid(query.teamId)) {
    throw new TimesheetApiError(400, "INVALID_TEAM", "teamId must be a team id.");
  }
  await assertApproverOfSomeone(userId, orgId, client);

  const resolved = await resolveApprovalWeek(userId, orgId, query.week, client, now);
  const members = await listApprovableMembers(userId, orgId, query.teamId || null, client);
  // The team filter's options come from everyone, so choosing one does not remove the others.
  const everyone = query.teamId ? await listApprovableMembers(userId, orgId, null, client) : members;
  const teams = await client.query(TEAMS_SQL, [orgId, everyone.map(m => m.id)]);
  const saved = await client.query(WEEK_ROWS_SQL, [orgId, resolved.weekStart, members.map(m => m.id)]);
  const rowByUser = new Map(saved.rows.map(row => [row.user_id as string, row]));

  const rows = await mapInBatches(members, QUEUE_CONCURRENCY, async member => {
    const week = await getUserWeekHours(member.id, orgId, resolved.weekStart, { db: client, createRow: false });
    // Exempt members have no timesheet. A week that ended before approvals started, or before the
    // member joined, needs none.
    if (!week.hasTimesheet || week.preApprovals || week.beforeJoining) return null;

    const row = rowByUser.get(member.id);
    const status = (row?.status as TimesheetStatus | undefined) ?? "open";
    // An approved week shows what was approved. Any other week is live, so later leave approvals show.
    const stored = status === "approved" && row?.required_seconds != null && row?.reported_seconds != null;
    const requiredSeconds = stored ? Number(row?.required_seconds) : week.requiredSeconds;
    const reportedSeconds = stored ? Number(row?.reported_seconds) : week.reportedSeconds;
    const submitDue = getSubmitDue(week.periodEnd, week.timezone, resolved.submitDeadlineOffsetMin);
    const auto = status === "approved" && row?.decision_action === "auto_approved";

    return {
      member,
      timesheetId: (row?.id as string | undefined) ?? null,
      status,
      version: row ? Number(row.version) : null,
      requiredSeconds,
      reportedSeconds,
      availableSeconds: requiredSeconds - reportedSeconds,
      short: status === "submitted" && missingSeconds(requiredSeconds, reportedSeconds) > 0,
      submittedAt: (row?.submitted_at as Date | null | undefined) ?? null,
      decision:
        (status === "approved" || status === "rejected") && row?.decided_at
          ? {
              auto,
              by: auto ? null : ((row.decided_by_name as string | null) ?? null),
              byId: auto ? null : ((row.decided_by as string | null) ?? null),
              avatarUrl: auto ? null : ((row.decided_by_avatar as string | null) ?? null),
              at: row.decided_at as Date,
            }
          : null,
      // An approval clears the reason, so one on a submitted week means it was sent back before.
      resubmitted: status === "submitted" && row?.rejection_reason != null,
      // Not submitted: "due {date}" before the deadline, overdue after it.
      submitDueAt: submitDue.format(),
      overdue: status === "open" && submitDue.isBefore(now),
      // The member must be able to open the week: inside the window, or submitted before.
      remindable:
        (status === "open" || status === "rejected") &&
        (resolved.weekStart >= resolved.backEarliest || row?.ever_submitted === true),
      lastRemindedAt: (row?.last_reminded_at as Date | null | undefined) ?? null,
      remindedToday: await wasRemindedToday(client, member.id, row?.last_reminded_at as Date | null | undefined, now),
    };
  });

  const listed = rows.filter(<T>(row: T | null): row is T => row !== null);
  const counts: Record<TimesheetStatus, number> = { open: 0, submitted: 0, approved: 0, rejected: 0 };
  for (const row of listed) counts[row.status] += 1;

  return {
    weekStart: resolved.weekStart,
    teams: teams.rows.map(t => ({ id: t.id as string, name: t.name as string })),
    counts,
    rows: query.status ? listed.filter(row => row.status === query.status) : listed,
    window: {
      earliest: resolved.window.earliest,
      latest: resolved.window.currentWeekStart,
      backEarliest: resolved.backEarliest,
    },
  };
}

const DETAIL_ROW_SQL = `
  SELECT ts.id, ts.user_id, ts.week_start::text AS week_start, ts.status, ts.version, ts.required_seconds,
         ts.reported_seconds, ts.submitted_at, ts.submit_note, ts.decided_at, ts.decided_by, ts.rejection_reason,
         d.name AS decided_by_name, d.avatar_url AS decided_by_avatar, u.name AS member_name, u.avatar_url AS member_avatar
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    LEFT JOIN users d ON d.id = ts.decided_by
   WHERE ts.id = $1 AND ts.organization_id = $2`;

/** GET /approvals/:timesheetId. The week as the member sees it, read only, at any age. */
export async function getApprovalDetail(user: IPassportSession, timesheetId: string, client: Queryable = db) {
  const userId = user.id as string;
  const orgId = user.organization_id as string;
  await assertTimesheetsOn(orgId, client);
  if (!isValidUuid(timesheetId)) throw timesheetNotFound();
  const row = (await client.query(DETAIL_ROW_SQL, [timesheetId, orgId])).rows[0];
  if (!row) throw timesheetNotFound();
  const subjectId = row.user_id as string;
  if (!(await canApprove(userId, subjectId, orgId, client))) throw notApprover();

  const week = await getUserWeekHours(subjectId, orgId, row.week_start as string, { db: client, createRow: false });
  if (!week.hasTimesheet) throw timesheetsNotEnabled(week.reason);

  const ctx = { userId: subjectId, orgId };
  const [events, grid, approvers] = await Promise.all([
    loadEvents(client, timesheetId),
    loadGrid(client, ctx, week.periodStart, week.periodEnd, week.timezone),
    loadApprovers(client, ctx),
  ]);

  const status = row.status as TimesheetStatus;
  const approved = status === "approved" ? approvedTotals(week, row) : null;
  const requiredSeconds = approved?.requiredSeconds ?? week.requiredSeconds;
  const reportedSeconds = approved?.reportedSeconds ?? week.reportedSeconds;
  const rejected = row.rejection_reason == null ? undefined : [...events].reverse().find(e => e.action === "rejected");

  return {
    timesheetId,
    member: { id: subjectId, name: (row.member_name as string | null) ?? null, avatarUrl: (row.member_avatar as string | null) ?? null },
    weekStart: week.weekStart,
    weekEnd: week.weekEnd,
    timezone: week.timezone,
    status,
    version: Number(row.version),
    requiredSeconds,
    loggedSeconds: week.loggedSeconds,
    leaveSeconds: approved?.leaveSeconds ?? week.leaveSeconds,
    reportedSeconds,
    availableSeconds: requiredSeconds - reportedSeconds,
    short: status === "submitted" && missingSeconds(requiredSeconds, reportedSeconds) > 0,
    submittedAt: (row.submitted_at as Date | null) ?? null,
    submitNote: (row.submit_note as string | null) ?? null,
    /** The last time this week was sent back, until it is approved. */
    previousRejection:
      row.rejection_reason == null
        ? null
        : {
            reason: row.rejection_reason as string,
            by: (rejected?.actor_name as string | null | undefined) ?? null,
            at: (rejected?.created_at as Date | undefined) ?? null,
          },
    decision: toDecision(status, row, events),
    approvers,
    events: toEvents(events),
    ...toWeekDays(week),
    ...(approved ? { countTimeOff: approved.countTimeOff } : {}),
    grid,
    showTeamLabel: grid.some(r => r.teamName !== null),
  };
}
