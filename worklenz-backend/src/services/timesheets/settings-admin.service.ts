import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { AUDIT_EVENT_TYPE, AuditEventTypeId } from "../../shared/audit-log-constants";
import { canUseFeature } from "../../shared/entitlements/gates";
import {
  assertDeadlineOrder,
  invalidSetting,
  OrgTimesheetSettings,
  parseSettingsUpdate,
  SettingName,
  weeklyHoursValue,
} from "../../shared/timesheet-settings-rules";
import { isValidUuid } from "../../shared/validation-helpers";
import { actorFromSessionUser, logAuditEvent } from "../audit-log.service";
import { TimesheetApiError } from "./timesheet-errors";
import { Queryable } from "./timesheet-settings.service";

/**
 * The organization's timesheet settings and per-member overrides (S9). The routes admit Owners and Admins
 * only. Every changed value is written to the audit log with its old and new value.
 */

const COLUMNS: Record<SettingName, string> = {
  enabled: "enabled",
  weekStartDay: "week_start_day",
  weeklyHours: "weekly_hours",
  countTimeOff: "count_time_off",
  strictSubmit: "strict_submit",
  submitDeadlineOffsetMin: "submit_deadline_offset_min",
  approvalDeadlineOffsetMin: "approval_deadline_offset_min",
  backWeeks: "back_weeks",
  forwardWeeks: "forward_weeks",
  maxOptionalApprovers: "max_optional_approvers",
  emailEnabled: "email_enabled",
  emailOnApprove: "email_on_approve",
  autoRemindMembers: "auto_remind_members",
  autoRemindApprovers: "auto_remind_approvers",
  lockApproved: "lock_approved",
  reportsApprovedOnly: "reports_approved_only",
};

/** The column defaults (S1), for an organization with no row yet. */
const DEFAULTS: OrgTimesheetSettings = {
  enabled: false,
  weekStartDay: 1,
  weeklyHours: null,
  countTimeOff: true,
  strictSubmit: false,
  submitDeadlineOffsetMin: -1,
  approvalDeadlineOffsetMin: 4319,
  backWeeks: 3,
  forwardWeeks: 3,
  maxOptionalApprovers: 3,
  emailEnabled: true,
  emailOnApprove: false,
  autoRemindMembers: true,
  autoRemindApprovers: true,
  lockApproved: true,
  reportsApprovedOnly: false,
};

const SELECT_SQL = `SELECT ${Object.values(COLUMNS).join(", ")}, approvals_enabled_at
  FROM timesheet_settings WHERE organization_id = $1`;

function toSettings(row: Record<string, unknown> | undefined): OrgTimesheetSettings {
  if (!row) return { ...DEFAULTS };
  const settings: Record<string, unknown> = {};
  for (const [name, column] of Object.entries(COLUMNS)) settings[name] = row[column];
  // NUMERIC arrives as a string.
  settings.weeklyHours = row.weekly_hours == null ? null : Number(row.weekly_hours);
  return settings as unknown as OrgTimesheetSettings;
}

const hasTimesheetRows = async (orgId: string, client: Queryable): Promise<boolean> =>
  (await client.query("SELECT EXISTS (SELECT 1 FROM timesheets WHERE organization_id = $1) AS found", [orgId])).rows[0]
    ?.found === true;

/** hours_per_day x working days: what a week requires while weeklyHours is empty. */
async function computedWeeklyHours(orgId: string, client: Queryable): Promise<number> {
  const org = await client.query("SELECT hours_per_day FROM organizations WHERE id = $1", [orgId]);
  const days = await client.query(
    `SELECT monday, tuesday, wednesday, thursday, friday, saturday, sunday
       FROM organization_working_days WHERE organization_id = $1`,
    [orgId]
  );
  const working = days.rows[0] ? Object.values(days.rows[0]).filter(flag => flag === true).length : 5;
  return Number(org.rows[0]?.hours_per_day ?? 8) * working;
}

/** GET /settings. Readable on every plan, so a locked preview can say what it is. */
export async function getSettings(user: IPassportSession, client: Queryable = db) {
  const orgId = user.organization_id as string;
  const row = (await client.query(SELECT_SQL, [orgId])).rows[0];
  return {
    approvalsLocked: !canUseFeature(user, "timesheet_approvals"),
    settings: toSettings(row),
    approvalsEnabledAt: (row?.approvals_enabled_at as Date | null | undefined) ?? null,
    weekStartLocked: await hasTimesheetRows(orgId, client),
    computedWeeklyHours: await computedWeeklyHours(orgId, client),
  };
}

const shown = (value: unknown): string => (value === null || value === undefined ? "default" : String(value));

function audit(user: IPassportSession, eventType: AuditEventTypeId, description: string, before: unknown, after: unknown) {
  logAuditEvent({
    organizationId: user.organization_id as string,
    actor: actorFromSessionUser(user),
    eventType,
    description,
    oldValue: shown(before),
    newValue: shown(after),
  });
}

async function inTransaction<T>(run: (client: Queryable) => Promise<T>): Promise<T> {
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

/**
 * PUT /settings. A partial update. approvals_enabled_at is set the first time timesheets are turned on and
 * never moves; turning them off keeps every row.
 */
export async function updateSettings(user: IPassportSession, body: unknown) {
  const orgId = user.organization_id as string;
  const update = parseSettingsUpdate(body);

  const changes = await inTransaction(async client => {
    await client.query("INSERT INTO timesheet_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING", [orgId]);
    const before = toSettings((await client.query(`${SELECT_SQL} FOR UPDATE`, [orgId])).rows[0]);
    const after = { ...before, ...update };
    const changed = (Object.keys(update) as SettingName[]).filter(name => before[name] !== after[name]);

    if (changed.includes("weekStartDay") && (await hasTimesheetRows(orgId, client))) {
      throw new TimesheetApiError(422, "WEEK_START_LOCKED", "The week start cannot change once timesheets exist.", {
        field: "weekStartDay",
      });
    }
    if (changed.includes("submitDeadlineOffsetMin") || changed.includes("approvalDeadlineOffsetMin")) {
      assertDeadlineOrder(after);
    }
    if (changed.length) {
      const sets = changed.map((name, index) => `${COLUMNS[name]} = $${index + 2}`);
      if (changed.includes("enabled") && after.enabled) sets.push("approvals_enabled_at = COALESCE(approvals_enabled_at, now())");
      await client.query(
        `UPDATE timesheet_settings SET ${sets.join(", ")}, updated_at = now() WHERE organization_id = $1`,
        [orgId, ...changed.map(name => after[name])]
      );
    }
    return changed.map(name => ({ name, before: before[name], after: after[name] }));
  });

  for (const change of changes) {
    audit(user, AUDIT_EVENT_TYPE.TIMESHEET_SETTING_CHANGED.id, `Timesheet setting ${change.name} changed`, change.before, change.after);
  }
  return getSettings(user);
}

/** Active people of the organization who are not guests everywhere. $2 is a search on name or email. */
const MEMBERS_FROM = `
  FROM users u
  LEFT JOIN timesheet_member_settings s ON s.user_id = u.id AND s.organization_id = $1
 WHERE EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id AND t.organization_id = $1
                WHERE tm.user_id = u.id AND tm.active IS NOT FALSE AND tm.is_guest IS NOT TRUE)
   AND ($2::text IS NULL OR u.name ILIKE $2 OR u.email ILIKE $2)`;

const MAX_PAGE_SIZE = 100;

const positive = (value: unknown, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** GET /settings/members, one page of the members with their override and exemption. */
export async function listMemberSettings(
  user: IPassportSession,
  query: { search?: unknown; page?: unknown; pageSize?: unknown },
  client: Queryable = db
) {
  const orgId = user.organization_id as string;
  const page = positive(query.page, 1);
  const pageSize = Math.min(positive(query.pageSize, 20), MAX_PAGE_SIZE);
  const text = typeof query.search === "string" ? query.search.trim().slice(0, 100) : "";
  const search = text ? `%${text.replace(/[\\%_]/g, "\\$&")}%` : null;

  const total = await client.query(`SELECT COUNT(*)::int AS count ${MEMBERS_FROM}`, [orgId, search]);
  const rows = await client.query(
    `SELECT u.id, u.name, u.email, u.avatar_url, s.weekly_hours_override, s.exempt
     ${MEMBERS_FROM}
     ORDER BY u.name, u.id
     LIMIT $3 OFFSET $4`,
    [orgId, search, pageSize, (page - 1) * pageSize]
  );
  return {
    total: Number(total.rows[0]?.count ?? 0),
    page,
    pageSize,
    members: rows.rows.map(row => ({
      userId: row.id as string,
      name: (row.name as string | null) ?? null,
      email: (row.email as string | null) ?? null,
      avatarUrl: (row.avatar_url as string | null) ?? null,
      weeklyHoursOverride: row.weekly_hours_override == null ? null : Number(row.weekly_hours_override),
      exempt: row.exempt === true,
    })),
  };
}

/** PUT /settings/members. Changes one member's override, exemption, or both. */
export async function updateMemberSettings(
  user: IPassportSession,
  body: { userId?: unknown; weeklyHoursOverride?: unknown; exempt?: unknown }
) {
  const orgId = user.organization_id as string;
  const userId = body.userId;
  if (body.exempt !== undefined && typeof body.exempt !== "boolean") throw invalidSetting("exempt", "exempt must be true or false.");
  const hours =
    body.weeklyHoursOverride === undefined ? undefined : weeklyHoursValue(body.weeklyHoursOverride, "weeklyHoursOverride");
  if (hours === undefined && body.exempt === undefined) throw invalidSetting("body", "Send what to change.");
  const notFound = () => new TimesheetApiError(404, "MEMBER_NOT_FOUND", "This member is not in the organization.");
  if (typeof userId !== "string" || !isValidUuid(userId)) throw notFound();

  const change = await inTransaction(async client => {
    const member = (
      await client.query(
        `SELECT u.name FROM users u WHERE u.id = $2
            AND EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id AND t.organization_id = $1
                         WHERE tm.user_id = u.id AND tm.active IS NOT FALSE AND tm.is_guest IS NOT TRUE)`,
        [orgId, userId]
      )
    ).rows[0];
    if (!member) throw notFound();
    await client.query(
      "INSERT INTO timesheet_member_settings (organization_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [orgId, userId]
    );
    const row = (
      await client.query(
        `SELECT weekly_hours_override, exempt FROM timesheet_member_settings
          WHERE organization_id = $1 AND user_id = $2 FOR UPDATE`,
        [orgId, userId]
      )
    ).rows[0];
    const before = {
      weeklyHoursOverride: row.weekly_hours_override == null ? null : Number(row.weekly_hours_override),
      exempt: row.exempt === true,
    };
    const after = {
      weeklyHoursOverride: hours === undefined ? before.weeklyHoursOverride : hours,
      exempt: body.exempt === undefined ? before.exempt : (body.exempt as boolean),
    };
    await client.query(
      `UPDATE timesheet_member_settings SET weekly_hours_override = $3, exempt = $4, updated_at = now()
        WHERE organization_id = $1 AND user_id = $2`,
      [orgId, userId, after.weeklyHoursOverride, after.exempt]
    );
    return { name: (member.name as string | null) ?? "a member", before, after };
  });

  const event = AUDIT_EVENT_TYPE.TIMESHEET_MEMBER_CHANGED.id;
  if (change.before.weeklyHoursOverride !== change.after.weeklyHoursOverride) {
    audit(user, event, `Timesheet weekly hours of ${change.name} changed`, change.before.weeklyHoursOverride, change.after.weeklyHoursOverride);
  }
  if (change.before.exempt !== change.after.exempt) {
    audit(user, event, `Timesheet exemption of ${change.name} changed`, change.before.exempt, change.after.exempt);
  }
  return { userId, ...change.after };
}
