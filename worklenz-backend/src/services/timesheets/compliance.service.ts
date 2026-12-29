import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { addDays } from "../../shared/task-hours";
import { getSubmitDue } from "../../shared/timesheet-approval-rules";
import { computeWeekBounds, isValidTimezone, localDay, snapToWeekStart } from "../../shared/timesheet-week";
import { encodeCsv } from "../../shared/csv-utils";
import { isOwnerOrAdminInOrg, isTeamLeadWithReports } from "./approvers.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { getTimesheetSettings, getTimesheetWindowSettings, Queryable } from "./timesheet-settings.service";
import { getDefaultTimezone, resolveMemberTimezone } from "./week.service";

/**
 * Timesheet compliance (S12, BE-14): for a range of weeks, by team. Worked out from timesheets and
 * timesheet_events only, so it is the same on self-hosted installs.
 *
 * The unit is one member's week. A week is due when the member needs a timesheet for it (not exempt
 * or a guest, not before approvals or before they joined) and its submission deadline has passed, or
 * it was already submitted.
 *  - on time / late: by the first submission against the deadline;
 *  - missing: due with nothing submitted (never submitted, or recalled and not sent again);
 *  - approved / rejected: the week's status now;
 *  - approval lag: latest submission to the decision on it (approve or reject). Auto-approvals are
 *    left out.
 * Someone in several teams appears in each, and once in the total.
 */

export interface ComplianceCounts {
  members: number;
  due: number;
  onTime: number;
  late: number;
  missing: number;
  approved: number;
  rejected: number;
  /** Average over the decided weeks, or null when none was decided by a person. */
  approvalLagSeconds: number | null;
}

export interface ComplianceReport {
  /** Week starts, inclusive. */
  from: string;
  to: string;
  /** "reports": a Team Lead, who sees their own reports only. */
  scope: "organization" | "reports";
  teams: Array<{ teamId: string; name: string } & ComplianceCounts>;
  total: ComplianceCounts;
}

const MAX_WEEKS = 53;
const DEFAULT_WEEKS_BACK = 3;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const invalidRange = (message: string) => new TimesheetApiError(400, "INVALID_RANGE", message);

// One row per member and team. A Team Lead ($2) gets only the memberships that report to them.
const MEMBERS_SQL = `
  SELECT u.id AS user_id, t.id AS team_id, t.name AS team_name, tz.name AS timezone
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $1
    JOIN users u ON u.id = tm.user_id
    LEFT JOIN timezones tz ON tz.id = u.timezone_id
   WHERE tm.active IS NOT FALSE AND tm.is_guest IS NOT TRUE
     AND ($2::uuid IS NULL OR EXISTS (
           SELECT 1 FROM team_members mgr
             JOIN roles r ON r.id = mgr.role_id AND LOWER(r.name) = 'team lead'
            WHERE mgr.id = tm.reports_to_member_id AND mgr.user_id = $2::uuid AND mgr.active IS NOT FALSE))
     AND NOT EXISTS (SELECT 1 FROM timesheet_member_settings s
                      WHERE s.organization_id = $1 AND s.user_id = u.id AND s.exempt)
   ORDER BY t.name, t.id, u.id`;

const JOINED_SQL = `
  SELECT tm.user_id, MIN(tm.created_at) AS joined_at
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $1
   WHERE tm.user_id = ANY($2::uuid[]) AND tm.active IS NOT FALSE
   GROUP BY tm.user_id`;

const WEEKS_SQL = `
  SELECT ts.user_id, ts.week_start::text AS week_start, ts.status, ts.timezone, ts.period_end, e.events
    FROM timesheets ts
    LEFT JOIN LATERAL (
      SELECT JSON_AGG(JSON_BUILD_OBJECT('action', ev.action, 'at', ev.created_at) ORDER BY ev.created_at, ev.id) AS events
        FROM timesheet_events ev
       WHERE ev.timesheet_id = ts.id
         AND ev.action IN ('submitted', 'resubmitted', 'recalled', 'approved', 'rejected', 'auto_approved')
    ) e ON TRUE
   WHERE ts.organization_id = $1 AND ts.user_id = ANY($2::uuid[]) AND ts.week_start BETWEEN $3::date AND $4::date`;

interface WeekEvent {
  action: string;
  at: string;
}

interface WeekOutcome {
  onTime: number;
  late: number;
  missing: number;
  approved: number;
  rejected: number;
  lagSeconds: number | null;
}

const isSubmission = (event: WeekEvent) => event.action === "submitted" || event.action === "resubmitted";

/** One due week, or null when it is not due yet. */
function judgeWeek(events: WeekEvent[], status: string, deadline: Date, now: Date): WeekOutcome | null {
  const first = events.find(isSubmission);
  const lastSent = [...events].reverse().find(e => isSubmission(e) || e.action === "recalled");
  const submitted = first !== undefined && lastSent?.action !== "recalled";
  if (!submitted && deadline >= now) return null;

  const outcome: WeekOutcome = { onTime: 0, late: 0, missing: 0, approved: 0, rejected: 0, lagSeconds: null };
  if (!submitted) return { ...outcome, missing: 1 };

  if (new Date(first.at) <= deadline) outcome.onTime = 1;
  else outcome.late = 1;
  if (status === "approved") outcome.approved = 1;
  if (status === "rejected") outcome.rejected = 1;

  let latest = -1;
  events.forEach((event, index) => { if (isSubmission(event)) latest = index; });
  const decision = events.slice(latest + 1).find(e => ["approved", "rejected", "auto_approved"].includes(e.action));
  if (decision && decision.action !== "auto_approved") {
    outcome.lagSeconds = (new Date(decision.at).getTime() - new Date(events[latest].at).getTime()) / 1000;
  }
  return outcome;
}

function addUp(memberIds: Iterable<string>, weeks: Map<string, WeekOutcome[]>): ComplianceCounts {
  const total: ComplianceCounts = {
    members: 0, due: 0, onTime: 0, late: 0, missing: 0, approved: 0, rejected: 0, approvalLagSeconds: null,
  };
  const lags: number[] = [];
  for (const memberId of memberIds) {
    const own = weeks.get(memberId) ?? [];
    if (!own.length) continue;
    total.members += 1;
    for (const week of own) {
      total.due += 1;
      total.onTime += week.onTime;
      total.late += week.late;
      total.missing += week.missing;
      total.approved += week.approved;
      total.rejected += week.rejected;
      if (week.lagSeconds !== null) lags.push(week.lagSeconds);
    }
  }
  if (lags.length) total.approvalLagSeconds = Math.round(lags.reduce((a, b) => a + b, 0) / lags.length);
  return total;
}

export interface ComplianceQuery {
  from?: string;
  to?: string;
}

export async function getComplianceReport(
  user: IPassportSession,
  query: ComplianceQuery = {},
  client: Queryable = db,
  now: Date = new Date()
): Promise<ComplianceReport> {
  const userId = user.id as string;
  const orgId = user.organization_id as string;
  const settings = await getTimesheetSettings(orgId, client);
  if (!settings.enabled) throw timesheetsNotEnabled("disabled");

  const isAdmin = await isOwnerOrAdminInOrg(userId, orgId, client);
  if (!isAdmin && !(await isTeamLeadWithReports(userId, orgId, client))) {
    throw new TimesheetApiError(403, "NOT_ALLOWED", "Compliance is for Owners, Admins and Team Leads.");
  }

  const { timezone } = await resolveMemberTimezone(client, userId, process.env);
  const currentWeek = snapToWeekStart(localDay(now, timezone), settings.weekStartDay);
  const { backWeeks } = await getTimesheetWindowSettings(orgId, client);
  const read = (value: string | undefined, fallback: string): string => {
    if (!value) return fallback;
    if (!DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw invalidRange("Dates must be YYYY-MM-DD.");
    return snapToWeekStart(value, settings.weekStartDay);
  };
  const to = read(query.to, currentWeek);
  const from = read(query.from, addDays(to, -7 * DEFAULT_WEEKS_BACK));
  if (from > to) throw invalidRange("The first week must not be after the last.");
  if (to > currentWeek) throw invalidRange("Compliance covers past weeks and the current week.");
  if (addDays(from, 7 * MAX_WEEKS) <= to) throw invalidRange(`Choose at most ${MAX_WEEKS} weeks.`);

  const memberships = (await client.query(MEMBERS_SQL, [orgId, isAdmin ? null : userId])).rows;
  const memberIds = Array.from(new Set(memberships.map(row => row.user_id as string)));
  const [joinedRows, weekRows] = await Promise.all([
    client.query(JOINED_SQL, [orgId, memberIds]),
    client.query(WEEKS_SQL, [orgId, memberIds, from, to]),
  ]);
  const joinedAt = new Map(joinedRows.rows.map(row => [row.user_id as string, new Date(row.joined_at as string | Date)]));
  const saved = new Map(weekRows.rows.map(row => [`${row.user_id}|${row.week_start}`, row]));
  const zoneOf = new Map(memberships.map(row => [row.user_id as string, row.timezone as string | null]));
  const { submitDeadlineOffsetMin } = await getTimesheetWindowSettings(orgId, client);
  const enabledAt = settings.approvalsEnabledAt;

  const weeks = new Map<string, WeekOutcome[]>();
  for (const memberId of memberIds) {
    const own = zoneOf.get(memberId);
    const zone = isValidTimezone(own) ? own : getDefaultTimezone();
    const joined = joinedAt.get(memberId);
    const outcomes: WeekOutcome[] = [];
    for (let weekStart = from; weekStart <= to; weekStart = addDays(weekStart, 7)) {
      const row = saved.get(`${memberId}|${weekStart}`);
      const events = (row?.events as WeekEvent[] | null | undefined) ?? [];
      const periodEnd = row ? new Date(row.period_end as string | Date) : computeWeekBounds(weekStart, zone).periodEnd;
      if (enabledAt && periodEnd <= enabledAt) continue;
      // A week they did submit stays, so someone who rejoins keeps their history.
      if (joined && periodEnd <= joined && !events.some(isSubmission)) continue;
      const deadline = getSubmitDue(periodEnd, (row?.timezone as string) ?? zone, submitDeadlineOffsetMin).toDate();
      const outcome = judgeWeek(events, (row?.status as string) ?? "open", deadline, now);
      if (outcome) outcomes.push(outcome);
    }
    weeks.set(memberId, outcomes);
  }

  const teams = new Map<string, { name: string; members: string[] }>();
  for (const row of memberships) {
    const team = teams.get(row.team_id as string) ?? { name: row.team_name as string, members: [] };
    team.members.push(row.user_id as string);
    teams.set(row.team_id as string, team);
  }

  return {
    from,
    to,
    scope: isAdmin ? "organization" : "reports",
    teams: Array.from(teams, ([teamId, team]) => ({ teamId, name: team.name, ...addUp(team.members, weeks) })),
    total: addUp(memberIds, weeks),
  };
}

export const COMPLIANCE_CSV_HEADERS = [
  "Team", "Members", "Weeks due", "Submitted on time", "Submitted late", "Missing",
  "Approved", "Rejected", "Average approval lag (hours)",
];

export function buildComplianceCsv(report: ComplianceReport): string {
  const row = (name: string, c: ComplianceCounts) => [
    name, c.members, c.due, c.onTime, c.late, c.missing, c.approved, c.rejected,
    c.approvalLagSeconds === null ? "" : (c.approvalLagSeconds / 3600).toFixed(1),
  ];
  const rows = [...report.teams.map(team => row(team.name, team)), row("Total", report.total)];
  return encodeCsv(COMPLIANCE_CSV_HEADERS, rows);
}

export const complianceFileName = (report: ComplianceReport): string =>
  `Timesheet-compliance-${report.from}-to-${report.to}.csv`;
