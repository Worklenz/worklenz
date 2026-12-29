import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { localDay } from "../../shared/timesheet-week";
import { isValidUuid } from "../../shared/validation-helpers";
import { auditTimesheet } from "./timesheet-audit.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { getMaxOptionalApprovers, getTimesheetSettings, Queryable } from "./timesheet-settings.service";
import { getUserWeekHours, isGuestEverywhere, resolveMemberTimezone } from "./week.service";

/**
 * Who can approve a person's week (Roles and approvers, Decisions after Prompt 3). Keyed by
 * (user_id, organization_id) and always by role NAME, never by is_admin or roles.admin_role.
 *
 * S4 needs two answers from it: "does anyone else besides the person approve their week?" (auto-approval)
 * and "does this user approve anyone?" (capabilities). S6 decides weeks with canApprove. The end of the
 * file manages the optional approvers (S8).
 */

export interface Approvers {
  /** Direct Team Lead of the subject in each of their teams (active, role "Team Lead"). */
  mandatory: string[];
  /** Up to max_optional_approvers from timesheet_optional_approvers, active in the org. */
  optional: string[];
  /** The organization's Owner. Can approve anyone in the org. */
  owner: string | null;
  /** Admins (by role name) of a team the subject belongs to. */
  admins: string[];
  /** Owner plus those Admins, shown only when mandatory is empty. */
  fallback: string[];
}

const APPROVERS_SQL = `
  SELECT 'mandatory' AS kind, mgr.user_id
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
    JOIN team_members mgr ON mgr.id = tm.reports_to_member_id AND mgr.active IS NOT FALSE
    JOIN roles r ON r.id = mgr.role_id AND LOWER(r.name) = 'team lead'
   WHERE tm.user_id = $1 AND tm.active IS NOT FALSE
  UNION
  SELECT 'optional', oa.approver_user_id
    FROM timesheet_optional_approvers oa
   WHERE oa.organization_id = $2 AND oa.user_id = $1
     AND EXISTS (SELECT 1 FROM team_members atm JOIN teams at ON at.id = atm.team_id
                  WHERE atm.user_id = oa.approver_user_id AND at.organization_id = $2 AND atm.active IS NOT FALSE
                    AND atm.is_guest IS NOT TRUE)
  UNION
  SELECT 'owner', o.user_id FROM organizations o WHERE o.id = $2
  UNION
  SELECT 'admin', adm.user_id
    FROM team_members me
    JOIN teams t ON t.id = me.team_id AND t.organization_id = $2
    JOIN team_members adm ON adm.team_id = me.team_id AND adm.active IS NOT FALSE
    JOIN roles r ON r.id = adm.role_id AND LOWER(r.name) = 'admin'
   WHERE me.user_id = $1 AND me.active IS NOT FALSE`;

const unique = (ids: string[]): string[] => Array.from(new Set(ids));

export async function getApprovers(
  subjectUserId: string,
  orgId: string,
  client: Queryable = db
): Promise<Approvers> {
  const result = await client.query(APPROVERS_SQL, [subjectUserId, orgId]);
  const pick = (kind: string): string[] =>
    unique(
      result.rows
        .filter(row => row.kind === kind && row.user_id != null && row.user_id !== subjectUserId)
        .map(row => row.user_id as string)
    );
  const mandatory = pick("mandatory");
  const owner = pick("owner")[0] ?? null;
  const admins = pick("admin");
  return {
    mandatory,
    optional: pick("optional"),
    owner,
    admins,
    fallback: mandatory.length === 0 ? unique([...(owner ? [owner] : []), ...admins]) : [],
  };
}

/** Every user who may approve this person's week. Never includes the person. */
export const approverIds = (approvers: Approvers): string[] =>
  unique([...approvers.mandatory, ...approvers.optional, ...(approvers.owner ? [approvers.owner] : []), ...approvers.admins]);

/**
 * May `actor` decide `subject`'s week? Never their own, and a guest everywhere has no timesheet. Checked at
 * decision time, so someone who no longer leads or shares a team has lost the right.
 */
export async function canApprove(
  actorUserId: string,
  subjectUserId: string,
  orgId: string,
  client: Queryable = db
): Promise<boolean> {
  if (actorUserId === subjectUserId) return false;
  if (await isGuestEverywhere(client, subjectUserId, orgId)) return false;
  return approverIds(await getApprovers(subjectUserId, orgId, client)).includes(actorUserId);
}

/**
 * The set form of canApprove, for the queue: every active member of the org whose week `actor` may decide.
 * The two must agree; timesheet-s6-approvals.integration.test.ts compares them pair by pair.
 */
const APPROVABLE_SQL = `
  SELECT u.id, u.name, u.avatar_url
    FROM users u
   WHERE u.id <> $1
     AND EXISTS (SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
                  WHERE tm.user_id = u.id AND tm.active IS NOT FALSE AND tm.is_guest IS NOT TRUE)
     AND ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
            WHERE tm.user_id = u.id AND tm.team_id = $3::uuid AND tm.active IS NOT FALSE))
     AND (
       EXISTS (SELECT 1 FROM organizations WHERE id = $2 AND user_id = $1)
       OR EXISTS (SELECT 1 FROM team_members tm
                    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
                    JOIN team_members adm ON adm.team_id = tm.team_id AND adm.user_id = $1 AND adm.active IS NOT FALSE
                    JOIN roles r ON r.id = adm.role_id AND LOWER(r.name) = 'admin'
                   WHERE tm.user_id = u.id AND tm.active IS NOT FALSE)
       OR EXISTS (SELECT 1 FROM team_members tm
                    JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
                    JOIN team_members mgr ON mgr.id = tm.reports_to_member_id AND mgr.user_id = $1 AND mgr.active IS NOT FALSE
                    JOIN roles r ON r.id = mgr.role_id AND LOWER(r.name) = 'team lead'
                   WHERE tm.user_id = u.id AND tm.active IS NOT FALSE)
       OR EXISTS (SELECT 1 FROM timesheet_optional_approvers oa
                   WHERE oa.organization_id = $2 AND oa.user_id = u.id AND oa.approver_user_id = $1
                     AND EXISTS (SELECT 1 FROM team_members atm JOIN teams at ON at.id = atm.team_id
                                  WHERE atm.user_id = $1 AND at.organization_id = $2 AND atm.active IS NOT FALSE
                                    AND atm.is_guest IS NOT TRUE))
     )
   ORDER BY u.name, u.id`;

export async function listApprovableMembers(
  actorUserId: string,
  orgId: string,
  teamId: string | null = null,
  client: Queryable = db
): Promise<Array<{ id: string; name: string | null; avatarUrl: string | null }>> {
  const result = await client.query(APPROVABLE_SQL, [actorUserId, orgId, teamId]);
  return result.rows.map(row => ({
    id: row.id as string,
    name: (row.name as string | null) ?? null,
    avatarUrl: (row.avatar_url as string | null) ?? null,
  }));
}

/** True when somebody other than the person can approve their week. False means auto-approval. */
export async function hasOtherApprover(subjectUserId: string, orgId: string, client: Queryable = db): Promise<boolean> {
  return approverIds(await getApprovers(subjectUserId, orgId, client)).length > 0;
}

/** True when the user can approve at least one person: Owner, Admin, a Team Lead with reports, or an optional approver. */
export async function isApproverOfAnyone(userId: string, orgId: string, client: Queryable = db): Promise<boolean> {
  const result = await client.query(
    `SELECT (
        EXISTS (SELECT 1 FROM organizations WHERE id = $2 AND user_id = $1)
        OR EXISTS (SELECT 1 FROM team_members tm
                     JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
                     JOIN roles r ON r.id = tm.role_id AND LOWER(r.name) = 'admin'
                    WHERE tm.user_id = $1 AND tm.active IS NOT FALSE)
        OR EXISTS (SELECT 1 FROM team_members lead
                     JOIN teams t ON t.id = lead.team_id AND t.organization_id = $2
                     JOIN roles r ON r.id = lead.role_id AND LOWER(r.name) = 'team lead'
                     JOIN team_members report ON report.reports_to_member_id = lead.id AND report.active IS NOT FALSE
                    WHERE lead.user_id = $1 AND lead.active IS NOT FALSE)
        OR EXISTS (SELECT 1 FROM timesheet_optional_approvers oa
                    WHERE oa.organization_id = $2 AND oa.approver_user_id = $1
                      AND EXISTS (SELECT 1 FROM team_members atm JOIN teams at ON at.id = atm.team_id
                                   WHERE atm.user_id = $1 AND at.organization_id = $2 AND atm.active IS NOT FALSE
                                     AND atm.is_guest IS NOT TRUE))
      ) AS is_approver`,
    [userId, orgId]
  );
  return result.rows[0]?.is_approver === true;
}

/** True when the user is a Team Lead (by role name) with at least one active direct report in the org. */
export async function isTeamLeadWithReports(userId: string, orgId: string, client: Queryable = db): Promise<boolean> {
  const result = await client.query(
    `SELECT EXISTS (SELECT 1 FROM team_members lead
                      JOIN teams t ON t.id = lead.team_id AND t.organization_id = $2
                      JOIN roles r ON r.id = lead.role_id AND LOWER(r.name) = 'team lead'
                      JOIN team_members report ON report.reports_to_member_id = lead.id AND report.active IS NOT FALSE
                     WHERE lead.user_id = $1 AND lead.active IS NOT FALSE) AS is_lead`,
    [userId, orgId]
  );
  return result.rows[0]?.is_lead === true;
}

/** Owner or Admin by role name in any team of the org. Drives isOrgAdmin (canManageApprovers adds Team Leads with reports). */
export async function isOwnerOrAdminInOrg(userId: string, orgId: string, client: Queryable = db): Promise<boolean> {
  const result = await client.query(
    `SELECT (
        EXISTS (SELECT 1 FROM organizations WHERE id = $2 AND user_id = $1)
        OR EXISTS (SELECT 1 FROM team_members tm
                     JOIN teams t ON t.id = tm.team_id AND t.organization_id = $2
                     JOIN roles r ON r.id = tm.role_id AND LOWER(r.name) IN ('admin', 'owner')
                    WHERE tm.user_id = $1 AND tm.active IS NOT FALSE)
      ) AS is_admin`,
    [userId, orgId]
  );
  return result.rows[0]?.is_admin === true;
}

/*
 * Managing optional approvers (S8).
 *
 * The organization's Owner manages everyone in it. Admins manage the members they share a team with. Both may
 * pick any active non-guest of the org.
 * A Team Lead manages their direct reports only and may pick only people who share a team with the member,
 * because an approver sees the whole week, other teams' tasks included. Nobody manages their own approvers.
 * Nothing is cached: canApprove and the queue read the table, so a change applies at once.
 */

export interface ApproverPerson {
  id: string;
  name: string | null;
  avatarUrl: string | null;
}

interface Membership {
  id: string;
  userId: string;
  teamId: string;
  role: string;
  isGuest: boolean;
  reportsToMemberId: string | null;
}

interface Directory {
  ownerId: string | null;
  people: Map<string, ApproverPerson>;
  memberships: Map<string, Membership[]>;
}

const DIRECTORY_SQL = `
  SELECT tm.id, tm.user_id, tm.team_id, LOWER(r.name) AS role, tm.is_guest, tm.reports_to_member_id,
         u.name, u.avatar_url, o.user_id AS owner_id
    FROM organizations o
    JOIN teams t ON t.organization_id = o.id
    JOIN team_members tm ON tm.team_id = t.id AND tm.active IS NOT FALSE
    JOIN users u ON u.id = tm.user_id
    LEFT JOIN roles r ON r.id = tm.role_id
   WHERE o.id = $1
   ORDER BY u.name, u.id`;

/** Every active membership of the organization, read once per request. */
async function loadDirectory(orgId: string, client: Queryable): Promise<Directory> {
  const { rows } = await client.query(DIRECTORY_SQL, [orgId]);
  const directory: Directory = { ownerId: null, people: new Map(), memberships: new Map() };
  for (const row of rows) {
    const userId = row.user_id as string;
    directory.ownerId = (row.owner_id as string | null) ?? null;
    directory.people.set(userId, {
      id: userId,
      name: (row.name as string | null) ?? null,
      avatarUrl: (row.avatar_url as string | null) ?? null,
    });
    const list = directory.memberships.get(userId) ?? [];
    list.push({
      id: row.id as string,
      userId,
      teamId: row.team_id as string,
      role: (row.role as string | null) ?? "",
      isGuest: row.is_guest === true,
      reportsToMemberId: (row.reports_to_member_id as string | null) ?? null,
    });
    directory.memberships.set(userId, list);
  }
  return directory;
}

const membershipsOf = (directory: Directory, userId: string) => directory.memberships.get(userId) ?? [];
const isNonGuest = (directory: Directory, userId: string) => membershipsOf(directory, userId).some(m => !m.isGuest);

/** How the actor may manage this member's approvers: as Owner/Admin, as their Team Lead, or not at all. */
function manageScope(directory: Directory, actorId: string, userId: string): "admin" | "lead" | null {
  if (actorId === userId) return null;
  const own = membershipsOf(directory, actorId);
  const theirs = membershipsOf(directory, userId);
  const theirTeams = new Set(theirs.map(m => m.teamId));
  if (directory.ownerId === actorId && theirs.length > 0) return "admin";
  if (own.some(m => theirTeams.has(m.teamId) && (m.role === "admin" || m.role === "owner"))) return "admin";
  const leadRows = new Set(own.filter(m => m.role === "team lead").map(m => m.id));
  return theirs.some(m => m.reportsToMemberId && leadRows.has(m.reportsToMemberId)) ? "lead" : null;
}

/** May this person be added as an optional approver of the member? Team Leads of the member already are one. */
function isEligible(
  directory: Directory,
  scope: "admin" | "lead",
  userId: string,
  mandatory: string[],
  candidateId: string
): boolean {
  if (candidateId === userId || mandatory.includes(candidateId) || !isNonGuest(directory, candidateId)) return false;
  if (scope === "admin") return true;
  const theirTeams = new Set(membershipsOf(directory, userId).map(m => m.teamId));
  return membershipsOf(directory, candidateId).some(m => !m.isGuest && theirTeams.has(m.teamId));
}

async function assertApprovalsOn(orgId: string, client: Queryable): Promise<void> {
  if (!(await getTimesheetSettings(orgId, client)).enabled) throw timesheetsNotEnabled("disabled");
}

const notManager = (): TimesheetApiError =>
  new TimesheetApiError(403, "NOT_APPROVER_MANAGER", "You cannot manage this member's approvers.");

const MEMBERS_AT_ONCE = 5;

/**
 * GET /approvers. The members the caller manages (not exempt, not guests), with their approvers and the
 * ids of the people who can still be added.
 */
export async function listManagedApprovers(user: IPassportSession, teamId?: string, client: Queryable = db) {
  const actorId = user.id as string;
  const orgId = user.organization_id as string;
  await assertApprovalsOn(orgId, client);
  if (teamId && !isValidUuid(teamId)) {
    throw new TimesheetApiError(400, "INVALID_TEAM", "teamId is not a valid id.");
  }
  if (!(await isOwnerOrAdminInOrg(actorId, orgId, client)) && !(await isTeamLeadWithReports(actorId, orgId, client))) {
    throw notManager();
  }

  const directory = await loadDirectory(orgId, client);
  const exempt = new Set(
    (
      await client.query("SELECT user_id FROM timesheet_member_settings WHERE organization_id = $1 AND exempt", [orgId])
    ).rows.map(row => row.user_id as string)
  );
  const managed = Array.from(directory.people.keys()).flatMap(userId => {
    const scope = manageScope(directory, actorId, userId);
    if (!scope || exempt.has(userId) || !isNonGuest(directory, userId)) return [];
    if (teamId && !membershipsOf(directory, userId).some(m => m.teamId === teamId)) return [];
    return [{ userId, scope }];
  });

  const people = Array.from(directory.people.values());
  const toPeople = (ids: string[]) => people.filter(p => ids.includes(p.id));
  const members = [];
  for (let start = 0; start < managed.length; start += MEMBERS_AT_ONCE) {
    members.push(
      ...(await Promise.all(
        managed.slice(start, start + MEMBERS_AT_ONCE).map(async ({ userId, scope }) => {
          const approvers = await getApprovers(userId, orgId, client);
          return {
            user: directory.people.get(userId) as ApproverPerson,
            mandatory: toPeople(approvers.mandatory),
            fallback: toPeople(approvers.fallback),
            optional: toPeople(approvers.optional),
            candidateIds: people
              .filter(p => !approvers.optional.includes(p.id))
              .filter(p => isEligible(directory, scope, userId, approvers.mandatory, p.id))
              .map(p => p.id),
          };
        })
      ))
    );
  }

  const offered = new Set(members.flatMap(m => m.candidateIds));
  return {
    max: await getMaxOptionalApprovers(orgId, client),
    people: people.filter(p => offered.has(p.id)),
    members,
  };
}

/** One change at a time per member, so two adds cannot both take the last free place. */
async function withMemberLock<T>(orgId: string, userId: string, run: (client: Queryable) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`timesheet-approvers:${orgId}:${userId}`]);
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

/** Refuses your own approvers and members you do not manage. */
async function assertManages(client: Queryable, actorId: string, userId: string, orgId: string) {
  if (actorId === userId) {
    throw new TimesheetApiError(403, "OWN_APPROVERS", "You cannot change your own approvers.");
  }
  const directory = await loadDirectory(orgId, client);
  const scope = manageScope(directory, actorId, userId);
  if (!scope) throw notManager();
  return { directory, scope };
}

/** The history line on the member's current week. Members without a timesheet (exempt) get none. */
async function recordChange(
  client: Queryable,
  action: "approver_added" | "approver_removed",
  change: { actorId: string; userId: string; orgId: string; approverName: string | null },
  now: Date
): Promise<void> {
  const { timezone } = await resolveMemberTimezone(client, change.userId, process.env);
  const week = await getUserWeekHours(change.userId, change.orgId, localDay(now, timezone), { db: client });
  if (!week.hasTimesheet || !week.timesheet) return;
  await client.query(
    `INSERT INTO timesheet_events (timesheet_id, action, actor_id, comment, created_at)
     VALUES ($1, $2, $3, $4, clock_timestamp())`,
    [week.timesheet.id, action, change.actorId, change.approverName]
  );
}

/** POST /approvers/:userId. Adding someone who is already there succeeds and records nothing. */
export async function addOptionalApprover(
  user: IPassportSession,
  userId: string,
  approverUserId: unknown,
  now = new Date()
) {
  const actorId = user.id as string;
  const orgId = user.organization_id as string;
  await assertApprovalsOn(orgId, db);
  if (!isValidUuid(userId)) throw notManager();
  const notEligible = () =>
    new TimesheetApiError(422, "APPROVER_NOT_ELIGIBLE", "This person cannot be an approver for this member.");

  const result = await withMemberLock(orgId, userId, async client => {
    const { directory, scope } = await assertManages(client, actorId, userId, orgId);
    if (typeof approverUserId !== "string" || !isValidUuid(approverUserId)) throw notEligible();
    if (approverUserId === userId) {
      throw new TimesheetApiError(422, "SELF_APPROVER", "A member cannot approve their own timesheet.");
    }
    const existing = await client.query(
      `SELECT 1 FROM timesheet_optional_approvers
        WHERE organization_id = $1 AND user_id = $2 AND approver_user_id = $3`,
      [orgId, userId, approverUserId]
    );
    if (existing.rows.length) return { userId, approverUserId, changed: false };

    const approvers = await getApprovers(userId, orgId, client);
    if (!isEligible(directory, scope, userId, approvers.mandatory, approverUserId)) throw notEligible();
    const max = await getMaxOptionalApprovers(orgId, client);
    if (approvers.optional.length >= max) {
      throw new TimesheetApiError(422, "MAX_OPTIONAL_APPROVERS", `A member can have at most ${max} optional approvers.`, { max });
    }

    await client.query(
      `INSERT INTO timesheet_optional_approvers (organization_id, user_id, approver_user_id, added_by)
       VALUES ($1, $2, $3, $4)`,
      [orgId, userId, approverUserId, actorId]
    );
    const approverName = directory.people.get(approverUserId)?.name ?? null;
    await recordChange(client, "approver_added", { actorId, userId, orgId, approverName }, now);
    return { userId, approverUserId, changed: true };
  });
  if (result.changed) auditTimesheet(user, { action: "approver_added", memberId: userId, approverId: approverUserId as string });
  return result;
}

/** DELETE /approvers/:userId/:approverUserId. Removing someone who is not there succeeds and records nothing. */
export async function removeOptionalApprover(
  user: IPassportSession,
  userId: string,
  approverUserId: string,
  now = new Date()
) {
  const actorId = user.id as string;
  const orgId = user.organization_id as string;
  await assertApprovalsOn(orgId, db);
  if (!isValidUuid(userId)) throw notManager();

  const result = await withMemberLock(orgId, userId, async client => {
    await assertManages(client, actorId, userId, orgId);
    if (!isValidUuid(approverUserId)) return { userId, approverUserId, changed: false };
    const removed = await client.query(
      `DELETE FROM timesheet_optional_approvers
        WHERE organization_id = $1 AND user_id = $2 AND approver_user_id = $3
        RETURNING (SELECT name FROM users WHERE id = $3) AS name`,
      [orgId, userId, approverUserId]
    );
    if (!removed.rows.length) return { userId, approverUserId, changed: false };
    const approverName = (removed.rows[0].name as string | null) ?? null;
    await recordChange(client, "approver_removed", { actorId, userId, orgId, approverName }, now);
    return { userId, approverUserId, changed: true };
  });
  if (result.changed) auditTimesheet(user, { action: "approver_removed", memberId: userId, approverId: approverUserId as string });
  return result;
}
