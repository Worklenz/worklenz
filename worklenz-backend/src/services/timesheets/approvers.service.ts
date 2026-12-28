import db from "../../config/db";
import { Queryable } from "./timesheet-settings.service";
import { isGuestEverywhere } from "./week.service";

/**
 * Who can approve a person's week (Roles and approvers, Decisions after Prompt 3). Keyed by
 * (user_id, organization_id) and always by role NAME, never by is_admin or roles.admin_role.
 *
 * S4 needs two answers from it: "does anyone else besides the person approve their week?" (auto-approval)
 * and "does this user approve anyone?" (capabilities). The approver APIs that decide weeks arrive in S6.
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
