import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { getSubmitDue, missingSeconds } from "../../shared/timesheet-approval-rules";
import { TimesheetStatus } from "../../shared/timesheet-week.types";
import { isValidUuid } from "../../shared/validation-helpers";
import { canApprove, isApproverOfAnyone, listApprovableMembers } from "./approvers.service";
import {
  loadApprovers,
  loadEvents,
  loadGrid,
  resolveRequestedWeek,
  toDecision,
  toEvents,
  toWeekDays,
} from "./my-week.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { getTimesheetSettings, Queryable } from "./timesheet-settings.service";
import { getUserWeekHours } from "./week.service";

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

/**
 * The week the approver views and reminds about: any week from the back limit up to the current one, in the
 * caller's timezone. Forward weeks are 400.
 */
export async function resolveApprovalWeek(userId: string, orgId: string, week: string | undefined, client: Queryable = db, now = new Date()) {
  const resolved = await resolveRequestedWeek({ userId, orgId }, week, client, now);
  if (resolved.weekStart > resolved.window.currentWeekStart) {
    throw new TimesheetApiError(400, "WEEK_OUT_OF_RANGE", "Approvals cover past weeks and the current week.", {
      earliest: resolved.window.earliest,
      latest: resolved.window.currentWeekStart,
    });
  }
  return resolved;
}

const WEEK_ROWS_SQL = `
  SELECT ts.id, ts.user_id, ts.status, ts.version, ts.required_seconds, ts.reported_seconds, ts.submitted_at,
         ts.decided_at, ts.decided_by, ts.rejection_reason, ts.last_reminded_at,
         d.name AS decided_by_name, d.avatar_url AS decided_by_avatar,
         (SELECT e.action FROM timesheet_events e
           WHERE e.timesheet_id = ts.id AND e.action IN ('approved', 'rejected', 'auto_approved')
           ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS decision_action
    FROM timesheets ts
    LEFT JOIN users d ON d.id = ts.decided_by
   WHERE ts.organization_id = $1 AND ts.week_start = $2::date AND ts.user_id = ANY($3::uuid[])`;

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
  if (!(await isApproverOfAnyone(userId, orgId, client))) {
    throw new TimesheetApiError(403, "NOT_APPROVER", "You do not approve anyone's timesheet.");
  }

  const resolved = await resolveApprovalWeek(userId, orgId, query.week, client, now);
  const members = await listApprovableMembers(userId, orgId, query.teamId || null, client);
  const saved = await client.query(WEEK_ROWS_SQL, [orgId, resolved.weekStart, members.map(m => m.id)]);
  const rowByUser = new Map(saved.rows.map(row => [row.user_id as string, row]));

  const rows = await mapInBatches(members, QUEUE_CONCURRENCY, async member => {
    const week = await getUserWeekHours(member.id, orgId, resolved.weekStart, { db: client, createRow: false });
    // Exempt members have no timesheet, and a week that ended before approvals started needs none.
    if (!week.hasTimesheet || week.preApprovals) return null;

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
      lastRemindedAt: (row?.last_reminded_at as Date | null | undefined) ?? null,
    };
  });

  const listed = rows.filter(<T>(row: T | null): row is T => row !== null);
  const counts: Record<TimesheetStatus, number> = { open: 0, submitted: 0, approved: 0, rejected: 0 };
  for (const row of listed) counts[row.status] += 1;

  return {
    weekStart: resolved.weekStart,
    counts,
    rows: query.status ? listed.filter(row => row.status === query.status) : listed,
    window: { earliest: resolved.window.earliest, latest: resolved.window.currentWeekStart },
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
  const stored = status === "approved" && row.required_seconds != null && row.reported_seconds != null;
  const requiredSeconds = stored ? Number(row.required_seconds) : week.requiredSeconds;
  const reportedSeconds = stored ? Number(row.reported_seconds) : week.reportedSeconds;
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
    leaveSeconds: week.leaveSeconds,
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
    grid,
    showTeamLabel: grid.some(r => r.teamName !== null),
  };
}
