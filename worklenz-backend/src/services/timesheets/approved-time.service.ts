import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { ServerResponse } from "../../models/server-response";
import { ApprovedTimeFilter, ApprovedTimeScope, approvedTimeSql } from "../../shared/approved-time-filter";
import { canUseFeature } from "../../shared/entitlements/gates";
import { getWeekWindow } from "../../shared/timesheet-submit-rules";
import { computeWeekBounds, isValidTimezone, localDay, snapToWeekStart } from "../../shared/timesheet-week";
import { Queryable } from "./timesheet-settings.service";
import { getDefaultTimezone } from "./week.service";

/** What a filtered report tells the screen. Only present while the organization setting is on. */
export interface ApprovedOnlyMeta {
  /** False when an Owner or Admin asked for all logged time. */
  applied: boolean;
  can_show_all: boolean;
  /** Time in the report's own scope that is waiting for approval. */
  pending_seconds: number;
}

export interface ReportApproval {
  /** Null when the report must not filter: setting off, plan without approvals, or "show all". */
  scope: ApprovedTimeScope | null;
  /** Undefined while the setting is off, so the response is unchanged. */
  meta?: ApprovedOnlyMeta;
}

export const UNFILTERED: ReportApproval = { scope: null };

export const countedFilter = (approval: ReportApproval): ApprovedTimeFilter | null =>
  approval.scope ? { scope: approval.scope, mode: "counted" } : null;

export const pendingFilter = (approval: ReportApproval): ApprovedTimeFilter | null =>
  approval.scope ? { scope: approval.scope, mode: "pending" } : null;

/** The response, plus `approved_only` while the setting is on. */
export function reportResponse<T>(data: T, approval: ReportApproval, pendingSeconds = 0): ServerResponse<T> {
  const response = new ServerResponse(true, data);
  if (!approval.meta) return response;
  return Object.assign(response, { approved_only: { ...approval.meta, pending_seconds: Math.round(pendingSeconds) } });
}

/** A project's logs: what the SQL functions behind a project report can see. */
export interface ProjectLogScope {
  projectId: string | null;
  includeArchived?: boolean;
  /** Only the tasks assigned to this team member. */
  assigneeId?: string | null;
}

export interface ProjectExclusions {
  /** For a report function's `_excluded_log_ids`. Null while the report does not filter. */
  excludedLogIds: string[] | null;
  pendingSeconds: number;
}

/**
 * The logs of one project that an approved-only report leaves out, and how much of that time is still
 * waiting for approval. Never reads another project's logs.
 */
export async function getProjectExclusions(
  approval: ReportApproval,
  { projectId, includeArchived, assigneeId }: ProjectLogScope,
  client: Queryable = db
): Promise<ProjectExclusions> {
  const counted = countedFilter(approval);
  if (!counted) return { excludedLogIds: null, pendingSeconds: 0 };

  const values: unknown[] = [projectId, includeArchived === true];
  const assigned = assigneeId
    ? ` AND EXISTS (SELECT 1 FROM tasks_assignees ta WHERE ta.task_id = t.id AND ta.team_member_id = $${values.push(assigneeId)}::uuid)`
    : "";
  const uncounted = approvedTimeSql(counted, values, "twl.user_id", "twl.created_at", " AND NOT ");
  const waiting = approvedTimeSql(pendingFilter(approval), values, "twl.user_id", "twl.created_at", "");
  const result = await client.query(
    `SELECT twl.id, CASE WHEN ${waiting} THEN twl.time_spent ELSE 0 END AS pending_time
       FROM task_work_log twl
       JOIN tasks t ON t.id = twl.task_id
      WHERE t.project_id = $1 AND ($2::boolean OR t.archived IS FALSE)${assigned}${uncounted}`,
    values
  );
  return {
    excludedLogIds: result.rows.map(row => row.id as string),
    pendingSeconds: result.rows.reduce((total, row) => total + Number(row.pending_time), 0),
  };
}

interface SettingRow {
  organization_id: string;
  approvals_enabled_at: Date | string;
  week_start_day: number;
  back_weeks: number;
  forward_weeks: number;
  is_team_admin?: boolean;
}

const wantsAll = (value: unknown): boolean => value === true || value === "true";

/**
 * Whether this request's report counts approved time only, and for whom. One query while the
 * setting is off.
 */
export async function resolveReportApproval(
  req: { user?: unknown; body?: Record<string, unknown>; query?: Record<string, unknown> },
  client: Queryable = db,
  now: Date = new Date()
): Promise<ReportApproval> {
  const user = req.user as IPassportSession | undefined;
  if (!user?.team_id) return UNFILTERED;

  const result = await client.query(
    `SELECT ts.organization_id, ts.approvals_enabled_at, ts.week_start_day, ts.back_weeks, ts.forward_weeks,
            (EXISTS (SELECT 1 FROM organizations o WHERE o.id = t.organization_id AND o.user_id = $2)
             OR EXISTS (SELECT 1 FROM team_members tm
                          JOIN roles r ON r.id = tm.role_id AND LOWER(r.name) IN ('owner', 'admin')
                         WHERE tm.team_id = t.id AND tm.user_id = $2 AND tm.active IS NOT FALSE)) AS is_team_admin
       FROM teams t
       JOIN timesheet_settings ts ON ts.organization_id = t.organization_id
      WHERE t.id = $1 AND ts.enabled AND ts.reports_approved_only AND ts.approvals_enabled_at IS NOT NULL`,
    [user.team_id, user.id]
  );
  const setting = result?.rows?.[0] as unknown as SettingRow | undefined;
  if (!setting?.organization_id || !canUseFeature(user, "timesheet_approvals")) return UNFILTERED;

  // By role name: the session's is_admin is also true for Team Leads.
  const canShowAll = user.owner === true || setting.is_team_admin === true;
  const meta = { applied: true, can_show_all: canShowAll, pending_seconds: 0 };
  if (canShowAll && (wantsAll(req.body?.show_all_time) || wantsAll(req.query?.show_all_time))) {
    return { scope: null, meta: { ...meta, applied: false } };
  }
  return { scope: await loadScope(client, setting, now), meta };
}

async function loadScope(client: Queryable, setting: SettingRow, now: Date): Promise<ApprovedTimeScope> {
  // Every membership, active or not: the same rules as the week service (guest everywhere, earliest
  // active membership), read for the whole organization at once.
  const people = await client.query(
    `SELECT u.id AS user_id, tz.name AS timezone,
            COALESCE(ms.exempt, FALSE) AS exempt,
            COALESCE(BOOL_AND(tm.is_guest) FILTER (WHERE tm.active IS NOT FALSE), FALSE) AS guest,
            MIN(tm.created_at) FILTER (WHERE tm.active IS NOT FALSE) AS joined_at
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN users u ON u.id = tm.user_id
       LEFT JOIN timezones tz ON tz.id = u.timezone_id
       LEFT JOIN timesheet_member_settings ms ON ms.user_id = u.id AND ms.organization_id = t.organization_id
      WHERE t.organization_id = $1
      GROUP BY u.id, tz.name, ms.exempt
      ORDER BY u.id`,
    [setting.organization_id]
  );

  const enabledAt = new Date(setting.approvals_enabled_at);
  const weekStartDay = Number(setting.week_start_day);
  const fallbackZone = getDefaultTimezone();

  const weekStartInstant = (instant: Date, timezone: string) =>
    computeWeekBounds(snapToWeekStart(localDay(instant, timezone), weekStartDay), timezone).periodStart.toISOString();
  const windowStartInstant = (timezone: string) => {
    const window = getWeekWindow(localDay(now, timezone), weekStartDay, Number(setting.back_weeks), Number(setting.forward_weeks));
    return computeWeekBounds(window.earliest, timezone).periodStart.toISOString();
  };

  const scope: ApprovedTimeScope = {
    organizationId: setting.organization_id,
    alwaysCounted: [],
    userIds: [],
    countedBefore: [],
    pendingFrom: [],
    otherCountedBefore: weekStartInstant(enabledAt, fallbackZone),
    otherPendingFrom: windowStartInstant(fallbackZone),
  };
  for (const row of people.rows) {
    const userId = row.user_id as string;
    if (row.exempt === true || row.guest === true) {
      scope.alwaysCounted.push(userId);
      continue;
    }
    const zone = isValidTimezone(row.timezone as string | null) ? (row.timezone as string) : fallbackZone;
    const joinedAt = row.joined_at ? new Date(row.joined_at as string | Date) : null;
    scope.userIds.push(userId);
    scope.countedBefore.push(weekStartInstant(joinedAt && joinedAt > enabledAt ? joinedAt : enabledAt, zone));
    scope.pendingFrom.push(windowStartInstant(zone));
  }
  return scope;
}
