import {
  buildAssigneeVisibleTasksClause,
  buildPrivilegedWorkspaceRoleExemptSql,
  getUsersWhoCanViewTask,
} from "../../shared/assignee-task-scope";
import { forbidden } from "./errors";
import { Queryable } from "./types";

/**
 * Staff access control for Client Portal v2 Discussions.
 *
 * Resolved once per request from the database (never trusting stale session flags) and passed
 * explicitly into every discussion service function so routes cannot accidentally query unscoped:
 *   - Owner / Admin: all threads in the team (same role rule as teamOwnerOrAdminValidator).
 *   - Active, non-guest project member: `project`, `task` and `file` threads of that project while
 *     the project still belongs to the thread's client. Never `approval` or `change_request`.
 *     When `projects.restrict_tasks_to_assignee` is ON for the project the task is in now, `task`
 *     threads reuse assignee-task-scope.
 *   - Active, non-guest account owner (`clients.account_owner_id`): every thread of that client while
 *     the client is not deleted, whether or not they are on the project.
 *   - Guests and inactive members: refused everything.
 */

export interface DiscussionScope {
  /** Workspace Owner or Admin (explicit role name Owner/Admin or roles.owner — NOT roles.admin_role, which includes Team Lead). */
  isAdmin: boolean;
  /** Caller is an active, non-guest member of the team (or team owner). */
  isActiveMember: boolean;
  /** Caller is an active guest in this team. Guests are refused all discussion endpoints. */
  isGuest: boolean;
  teamId: string;
  userId: string;
  /** Caller's `team_members.id` in this team when active and non-guest, or null. */
  teamMemberId: string | null;
  kind: "admin" | "member" | "system";
}

/**
 * Explicit scope for internal system callers (workspace-wide counts, board, overview) acting on
 * behalf of an Owner/Admin or background process. Never construct this in route handlers.
 */
export const systemDiscussionScope = (teamId: string, userId: string): DiscussionScope => ({
  isAdmin: true,
  isActiveMember: true,
  isGuest: false,
  teamId,
  userId,
  teamMemberId: null,
  kind: "system",
});

/** SQL predicate matching strictly workspace Owner or Admin (excludes Team Lead even when roles.admin_role = TRUE). */
export const OWNER_OR_ADMIN_ROLE_SQL = (roleAlias = "r"): string =>
  `(${roleAlias}.owner IS TRUE OR LOWER(TRIM(COALESCE(${roleAlias}.name, ''))) IN ('owner', 'admin'))`;

/**
 * Resolves the caller's discussion scope fresh from the database.
 */
export async function resolveDiscussionScope(
  q: Queryable,
  teamId: string,
  userId: string
): Promise<DiscussionScope> {
  const result = await q.query(
    `SELECT tm.id AS team_member_id,
            tm.active AS is_active,
            COALESCE(tm.is_guest, FALSE) AS is_guest,
            r.owner AS is_owner,
            r.name AS role_name,
            (t.user_id = $2::uuid) AS is_team_owner
       FROM teams t
       LEFT JOIN team_members tm ON tm.team_id = t.id AND tm.user_id = $2::uuid
       LEFT JOIN roles r ON r.id = tm.role_id
      WHERE t.id = $1::uuid
      LIMIT 1`,
    [teamId, userId]
  );

  const row = result.rows[0];
  if (!row) {
    return {
      isAdmin: false,
      isActiveMember: false,
      isGuest: false,
      teamId,
      userId,
      teamMemberId: null,
      kind: "member",
    };
  }

  const normalizedRole = typeof row.role_name === "string" ? row.role_name.trim().toLowerCase() : "";
  const isOwnerOrAdminRole =
    row.is_owner === true || normalizedRole === "owner" || normalizedRole === "admin";
  const isActive = row.is_active === true;
  const isGuest = isActive && row.is_guest === true && !isOwnerOrAdminRole;
  const isAdmin =
    (isActive && isOwnerOrAdminRole) ||
    (row.is_team_owner === true && row.team_member_id === null);
  const isActiveMember = isAdmin || (isActive && !isGuest);

  return {
    isAdmin,
    isActiveMember,
    isGuest,
    teamId,
    userId,
    teamMemberId: isActive && !isGuest ? (row.team_member_id as string) : null,
    kind: isAdmin ? "admin" : "member",
  };
}

/** Throws 403 when the caller is a guest or lacks active membership for discussion routes. */
export function assertDiscussionMember(scope: DiscussionScope): void {
  if (scope.isGuest) {
    throw forbidden("Guests cannot access client discussions", "GUEST_FORBIDDEN");
  }
  if (!scope.isActiveMember) {
    throw forbidden("You do not have access to client discussions", "FORBIDDEN");
  }
}

export interface ThreadAccessAliases {
  thread?: string;
  project?: string;
  client?: string;
}

/**
 * Builds a SQL boolean condition limiting visible `client_portal_threads` rows to `scope`,
 * appending any bound parameters directly to `params`.
 *
 * Expects `th` (`client_portal_threads`), `p` (`projects`, LEFT JOINed) and `c` (`clients`, JOINed)
 * unless overridden via `aliases`.
 */
export function buildThreadAccessSql(
  scope: DiscussionScope,
  params: unknown[],
  aliases: ThreadAccessAliases = {}
): string {
  if (scope.isAdmin) return "TRUE";
  if (!scope.isActiveMember || scope.isGuest || !scope.teamMemberId) return "FALSE";

  const th = aliases.thread ?? "th";
  const p = aliases.project ?? "p";
  const c = aliases.client ?? "c";

  const tmIdx = params.push(scope.teamMemberId);
  const uIdx = params.push(scope.userId);
  const tmParam = `$${tmIdx}::uuid`;
  const uParam = `$${uIdx}::uuid`;

  // The task may have moved: the rule of the project it is in now counts, as in `getUsersWhoCanViewTask`.
  // buildPrivilegedWorkspaceRoleExemptSql expects alias `p`.
  const privExempt = buildPrivilegedWorkspaceRoleExemptSql(uParam).replace(/\bp\./g, "tp_da.");

  return `(
    (
      ${c}.account_owner_id = ${tmParam}
      AND ${c}.deleted_at IS NULL
    )
    OR (
      ${th}.context_type IN ('project', 'task', 'file')
      AND ${p}.id IS NOT NULL
      AND ${p}.client_id IS NOT DISTINCT FROM ${th}.client_id
      AND EXISTS (
        SELECT 1
          FROM project_members pm_da
          LEFT JOIN project_access_levels pal_da ON pal_da.id = pm_da.project_access_level_id
         WHERE pm_da.project_id = ${th}.project_id
           AND pm_da.team_member_id = ${tmParam}
           AND COALESCE(pal_da.key, '') <> 'GUEST'
      )
      AND (
        ${th}.context_type <> 'task'
        OR EXISTS (
          SELECT 1
            FROM tasks t_da
            JOIN projects tp_da ON tp_da.id = t_da.project_id
           WHERE t_da.id = ${th}.context_task_id
             AND (
               COALESCE(tp_da.restrict_tasks_to_assignee, FALSE) = FALSE
               OR ${privExempt}
               OR EXISTS (
                 SELECT 1
                   FROM project_members pm_pm
                   JOIN project_access_levels pal_pm ON pal_pm.id = pm_pm.project_access_level_id
                  WHERE pm_pm.project_id = tp_da.id
                    AND pm_pm.team_member_id = ${tmParam}
                    AND pal_pm.key = 'PROJECT_MANAGER'
               )
             )
        )
        OR ${buildAssigneeVisibleTasksClause(`${th}.context_task_id`, tmIdx)}
      )
    )
  )`;
}

/** True when `scope` may open/start the General conversation of `clientId`. */
export async function canUseGeneralForClient(
  q: Queryable,
  scope: DiscussionScope,
  clientId: string
): Promise<boolean> {
  if (scope.isGuest || !scope.isActiveMember) return false;
  if (scope.isAdmin) {
    const result = await q.query(
      `SELECT 1 FROM clients WHERE id = $1::uuid AND team_id = $2::uuid AND deleted_at IS NULL LIMIT 1`,
      [clientId, scope.teamId]
    );
    return result.rows.length > 0;
  }
  if (!scope.teamMemberId) return false;
  const result = await q.query(
    `SELECT 1
       FROM clients
      WHERE id = $1::uuid
        AND team_id = $2::uuid
        AND deleted_at IS NULL
        AND account_owner_id = $3::uuid
      LIMIT 1`,
    [clientId, scope.teamId, scope.teamMemberId]
  );
  return result.rows.length > 0;
}

/** True when `scope` may access project-level discussion endpoints (options, start thread, attachment upload) for `projectId`. */
export async function canAccessProjectForDiscussions(
  q: Queryable,
  scope: DiscussionScope,
  projectId: string
): Promise<boolean> {
  if (scope.isGuest || !scope.isActiveMember) return false;
  if (scope.isAdmin) {
    const result = await q.query(
      `SELECT 1 FROM projects WHERE id = $1::uuid AND team_id = $2::uuid LIMIT 1`,
      [projectId, scope.teamId]
    );
    return result.rows.length > 0;
  }
  if (!scope.teamMemberId) return false;
  const result = await q.query(
    `SELECT 1
       FROM projects p
      WHERE p.id = $1::uuid
        AND p.team_id = $2::uuid
        AND (
          EXISTS (
            SELECT 1
              FROM project_members pm
              LEFT JOIN project_access_levels pal ON pal.id = pm.project_access_level_id
             WHERE pm.project_id = p.id
               AND pm.team_member_id = $3::uuid
               AND COALESCE(pal.key, '') <> 'GUEST'
          )
          OR EXISTS (
            SELECT 1
              FROM clients c
             WHERE c.id = p.client_id
               AND c.deleted_at IS NULL
               AND c.account_owner_id = $3::uuid
          )
        )
      LIMIT 1`,
    [projectId, scope.teamId, scope.teamMemberId]
  );
  return result.rows.length > 0;
}

/**
 * True when `fileId` is attached to a message `scope` can read. Same rules as `getThread`: the thread must be in
 * scope, and deleted and `client_only` messages do not count. Any other project file is refused.
 * The file's project must still belong to the thread's client: an account owner keeps the old threads of a
 * project that moved to another client, but its files now hold the new client's work.
 */
export async function canOpenDiscussionFile(
  q: Queryable,
  scope: DiscussionScope,
  fileId: string
): Promise<boolean> {
  const values: unknown[] = [scope.teamId, fileId];
  const accessSql = buildThreadAccessSql(scope, values);
  const result = await q.query(
    `SELECT 1
       FROM client_portal_thread_message_attachments a
       JOIN client_portal_thread_messages m ON m.id = a.message_id
       JOIN client_portal_threads th ON th.id = m.thread_id
       JOIN clients c ON c.id = th.client_id
       JOIN project_files pf ON pf.id = a.file_id
       JOIN projects fp ON fp.id = pf.project_id AND fp.client_id = th.client_id
       LEFT JOIN projects p ON p.id = th.project_id
      WHERE a.file_id = $2::uuid
        AND th.organization_team_id = $1::uuid
        AND m.visibility <> 'client_only'
        AND m.deleted_at IS NULL
        AND ${accessSql}
      LIMIT 1`,
    values
  );
  return result.rows.length > 0;
}

export interface DiscussionStaffRecipient {
  user_id: string;
  name: string;
  email: string;
  socket_id: string | null;
  team_name: string;
  is_admin: boolean;
}

/**
 * Staff recipients for a client message in a discussion thread, deduplicated by user id:
 *   - Every thread: Owners, Admins and the client's active non-guest account owner.
 *   - Project / task / file: also non-guest staff who wrote in that thread and can still open it
 *     (re-checking project membership, client_changed, and task assignee-scope via
 *     `getUsersWhoCanViewTask`).
 */
export async function getDiscussionStaffRecipients(
  q: Queryable,
  teamId: string,
  threadId: string
): Promise<DiscussionStaffRecipient[]> {
  const result = await q.query(
    `SELECT DISTINCT ON (u.id)
            u.id AS user_id,
            u.name,
            u.email,
            u.socket_id,
            t.name AS team_name,
            (${OWNER_OR_ADMIN_ROLE_SQL("r")} OR t.user_id = u.id) AS is_admin,
            (c.account_owner_id IS NOT DISTINCT FROM tm.id) AS is_account_owner,
            th.context_type,
            th.context_task_id
       FROM client_portal_threads th
       JOIN teams t ON t.id = th.organization_team_id
       JOIN clients c ON c.id = th.client_id
       LEFT JOIN projects p ON p.id = th.project_id
       JOIN team_members tm ON tm.team_id = th.organization_team_id AND tm.active IS TRUE
       JOIN roles r ON r.id = tm.role_id
       JOIN users u ON u.id = tm.user_id AND u.is_deleted IS NOT TRUE
      WHERE th.id = $2::uuid
        AND th.organization_team_id = $1::uuid
        AND (
          ${OWNER_OR_ADMIN_ROLE_SQL("r")}
          OR (
            c.deleted_at IS NULL
            AND COALESCE(tm.is_guest, FALSE) IS FALSE
            AND c.account_owner_id = tm.id
          )
          OR (
            COALESCE(tm.is_guest, FALSE) IS FALSE
            AND th.context_type IN ('project', 'task', 'file')
            AND p.id IS NOT NULL
            AND p.client_id IS NOT DISTINCT FROM th.client_id
            AND EXISTS (
              SELECT 1
                FROM client_portal_thread_messages m
               WHERE m.thread_id = th.id
                 AND m.author_side = 'internal'
                 AND m.author_user_id = u.id
                 AND m.deleted_at IS NULL
            )
            AND EXISTS (
              SELECT 1
                FROM project_members pm_da
                LEFT JOIN project_access_levels pal_da ON pal_da.id = pm_da.project_access_level_id
               WHERE pm_da.project_id = th.project_id
                 AND pm_da.team_member_id = tm.id
                 AND COALESCE(pal_da.key, '') <> 'GUEST'
            )
          )
        )
      ORDER BY u.id`,
    [teamId, threadId]
  );

  if (result.rows.length === 0) return [];

  const contextType = result.rows[0].context_type as string;
  const contextTaskId = result.rows[0].context_task_id as string | null;

  let viewableTaskUsers: Set<string> | null = null;
  if (contextType === "task" && contextTaskId) {
    const nonAdminIds = result.rows
      .filter(row => row.is_admin !== true && row.is_account_owner !== true)
      .map(row => row.user_id as string);
    if (nonAdminIds.length > 0) {
      viewableTaskUsers = await getUsersWhoCanViewTask(nonAdminIds, contextTaskId, q);
    }
  }

  return result.rows
    .filter(row => row.is_admin === true || row.is_account_owner === true || !viewableTaskUsers || viewableTaskUsers.has(row.user_id as string))
    .map(row => ({
      user_id: row.user_id as string,
      name: row.name as string,
      email: row.email as string,
      socket_id: (row.socket_id as string | null) ?? null,
      team_name: row.team_name as string,
      is_admin: row.is_admin === true,
    }));
}

/** In-app notification deep link for a discussion thread: Owner/Admin go to Client Portal, others to Home > Inbox. */
export const discussionLinkForStaff = (threadId: string, isAdmin: boolean): string =>
  isAdmin
    ? `/worklenz/client-portal/discussions/${threadId}`
    : `/worklenz/home/inbox?thread=${threadId}`;
