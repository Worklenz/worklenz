import { DiscussionScope, resolveDiscussionScope } from "./discussion-access";
import { Queryable } from "./types";

/**
 * Which parts of the Client Portal admin API an account owner can use.
 *
 * Owners and Admins use all of it. A client's account owner (`clients.account_owner_id`, an active,
 * non-guest member) works with their own clients only. Everybody else is refused, apart from the
 * Discussions routes, which have their own scope (see discussion-access.ts).
 *
 * Billing stays with Owners and Admins, and so does everything that would let an account owner see it, or decide
 * an approval, as the client: they can't get a sign-in link for a contact, make somebody a Client Admin, or let
 * somebody approve or see billing (see also `asAccountOwner` in updateClientUser).
 *
 * A project manager switches what the client sees of the projects they manage, and nothing else (PROJECT_MANAGER_RULES).
 *
 * A route that is in neither list is Owner/Admin only, so a new route is closed until somebody decides otherwise.
 */

export type OwnedItem =
  | "client"
  | "contact"
  | "project"
  | "milestone"
  | "task"
  | "file"
  | "approval"
  | "change_request"
  | "change_request_in_project";

/** What the rule needs from the request. */
export interface AccessRequest {
  method: string;
  /** Path below /portal, e.g. /v2/board. */
  path: string;
  query: Record<string, unknown>;
  body: Record<string, unknown>;
}

interface AccountOwnerRule {
  method: string;
  pattern: RegExp;
  /** The item that must belong to one of their clients. Without it, the handler filters by `portalClientIds`. */
  item?: OwnedItem;
  /** Where the id is when it is not the first id in the path. */
  id?: (request: AccessRequest) => unknown;
  /** Projects named in the body. Each must also belong to one of their clients. */
  projectIds?: (request: AccessRequest) => unknown;
  /** Extra condition on the request. */
  when?: (request: AccessRequest) => boolean;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isBlank = (value: unknown): boolean => value === undefined || value === null || value === "";

const UUID_SEGMENT = "([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})";

/** `:id` only matches a real id, so `/change-requests/billable` is never read as an item. */
const route = (path: string): RegExp => new RegExp(`^/v2${path.replace(/:id/g, UUID_SEGMENT)}/?$`);

const rule = (method: string, path: string, item?: OwnedItem, extra: Partial<AccountOwnerRule> = {}): AccountOwnerRule => ({
  method,
  pattern: route(path),
  item,
  ...extra,
});

export const ACCOUNT_OWNER_RULES: readonly AccountOwnerRule[] = [
  // Reference data for the pickers and dialogs. It holds nothing about a client.
  rule("GET", "/roles"),
  rule("GET", "/staff"),
  rule("GET", "/settings"),

  // Lists. Each handler keeps to the caller's own clients.
  rule("GET", "/counts"),
  rule("GET", "/board"),
  rule("GET", "/inbox"),
  rule("GET", "/organizations"),
  rule("GET", "/client-users"),
  rule("GET", "/projects"),
  rule("GET", "/approvals"),
  rule("GET", "/change-requests"),
  rule("GET", "/audit"),
  rule("GET", "/audit/export"),
  rule("GET", "/preview/users"),

  // The client. Changing its owner, deactivating, deleting and restoring it stay with Owners and Admins.
  rule("GET", "/board/:id", "client"),
  rule("GET", "/organizations/:id/overview", "client"),
  // Reading only: changing what a client sees includes invoices.
  rule("GET", "/organizations/:id/sections", "client"),

  // The people at the client.
  rule("POST", "/add-client", "client", {
    id: request => request.body.organization_id,
    when: request =>
      request.body.method === "existing_organization" &&
      isBlank(request.body.account_owner_id) &&
      request.body.role !== "admin" &&
      request.body.can_approve !== true &&
      request.body.sees_billing !== true,
    projectIds: request => request.body.project_ids,
  }),
  rule("GET", "/client-users/:id", "contact"),
  rule("PUT", "/client-users/:id", "contact"),
  rule("DELETE", "/client-users/:id", "contact"),
  rule("PUT", "/client-users/:id/projects", "contact", { projectIds: request => request.body.project_ids }),
  rule("POST", "/client-users/:id/resend", "contact"),
  rule("POST", "/client-users/:id/deactivate", "contact"),
  rule("POST", "/client-users/:id/reactivate", "contact"),
  rule("POST", "/client-users/:id/restore-account", "contact"),
  // Only the message, never the link: whoever opens a link is signed in as the contact.
  rule("GET", "/share-links/recipients", "client", {
    id: request => request.query.client_id,
    when: request => request.query.target_type !== "invoice",
  }),
  rule("POST", "/share-links", "contact", {
    id: request => request.body.contact_id,
    when: request => request.body.include_link === false && request.body.target_type !== "invoice",
  }),
  rule("GET", "/preview/:id", "contact"),
  rule("GET", "/preview/:id/projects/:id", "contact"),

  // The client's projects. Moving a project to a client stays with Owners and Admins.
  rule("GET", "/projects/:id", "project"),
  rule("PUT", "/projects/:id/portal", "project"),
  rule("GET", "/projects/:id/overview", "project"),
  rule("PUT", "/projects/:id/overview", "project"),
  rule("POST", "/projects/:id/updates", "project"),
  rule("POST", "/projects/:id/access", "project"),
  rule("DELETE", "/projects/:id/access/:id", "project"),
  rule("GET", "/projects/:id/milestones", "project"),
  rule("POST", "/projects/:id/milestones", "project"),
  rule("PUT", "/milestones/:id", "milestone"),
  rule("POST", "/milestones/:id/complete", "milestone"),
  rule("DELETE", "/milestones/:id", "milestone"),
  rule("GET", "/projects/:id/tasks", "project"),
  rule("PUT", "/tasks/:id", "task"),
  rule("GET", "/projects/:id/files", "project"),
  rule("PUT", "/files/:id", "file"),
  rule("GET", "/files/:id/versions", "file"),
  rule("POST", "/files/:id/versions/presign", "file"),
  rule("POST", "/files/:id/versions/confirm", "file"),

  // Approvals.
  rule("POST", "/approvals", "project", { id: request => request.body.project_id }),
  rule("GET", "/approvals/:id", "approval"),
  rule("PATCH", "/approvals/:id", "approval"),
  rule("DELETE", "/approvals/:id", "approval"),
  rule("POST", "/approvals/:id/send", "approval"),
  rule("POST", "/approvals/:id/cancel", "approval"),
  rule("POST", "/approvals/:id/resubmit", "approval"),
  rule("GET", "/projects/:id/approval-options", "project"),

  // Change requests. Converting one writes a task, so the project must still be this client's.
  rule("GET", "/change-requests/:id", "change_request"),
  rule("PUT", "/change-requests/:id", "change_request"),
  rule("POST", "/change-requests/:id/actions", "change_request"),
  rule("POST", "/change-requests/:id/convert", "change_request_in_project"),
  rule("GET", "/projects/:id/linkable-tasks", "project"),
];

// $1 = item id, $2 = team id, $3 = the caller's client ids.
const OWNED_ITEM_SQL: Record<OwnedItem, string> = {
  client: `SELECT 1 FROM clients c WHERE c.id = $1::uuid AND c.team_id = $2::uuid AND c.id = ANY($3::uuid[])`,
  contact: `SELECT 1 FROM client_contacts cc
             WHERE cc.id = $1::uuid AND cc.team_id = $2::uuid AND cc.client_id = ANY($3::uuid[])`,
  project: `SELECT 1 FROM projects p WHERE p.id = $1::uuid AND p.team_id = $2::uuid AND p.client_id = ANY($3::uuid[])`,
  milestone: `SELECT 1 FROM client_portal_milestones m JOIN projects p ON p.id = m.project_id
               WHERE m.id = $1::uuid AND p.team_id = $2::uuid AND p.client_id = ANY($3::uuid[])`,
  task: `SELECT 1 FROM tasks t JOIN projects p ON p.id = t.project_id
          WHERE t.id = $1::uuid AND p.team_id = $2::uuid AND p.client_id = ANY($3::uuid[])`,
  file: `SELECT 1 FROM project_files pf JOIN projects p ON p.id = pf.project_id
          WHERE pf.id = $1::uuid AND p.team_id = $2::uuid AND p.client_id = ANY($3::uuid[])`,
  approval: `SELECT 1 FROM client_portal_approvals a
              WHERE a.id = $1::uuid AND a.organization_team_id = $2::uuid AND a.client_id = ANY($3::uuid[])`,
  change_request: `SELECT 1 FROM client_portal_change_requests r
                    WHERE r.id = $1::uuid AND r.organization_team_id = $2::uuid AND r.client_id = ANY($3::uuid[])`,
  change_request_in_project: `SELECT 1 FROM client_portal_change_requests r
                                JOIN projects p ON p.id = r.project_id AND p.client_id = r.client_id
                               WHERE r.id = $1::uuid AND r.organization_team_id = $2::uuid AND r.client_id = ANY($3::uuid[])`,
};

/** The live clients `scope` is the account owner of. Always empty for guests and inactive members. */
export async function listOwnClientIds(q: Queryable, scope: DiscussionScope): Promise<string[]> {
  if (!scope.isActiveMember || scope.isGuest || !scope.teamMemberId) return [];
  const result = await q.query(
    `SELECT id FROM clients WHERE team_id = $1::uuid AND account_owner_id = $2::uuid AND deleted_at IS NULL`,
    [scope.teamId, scope.teamMemberId]
  );
  return result.rows.map(row => row.id as string);
}

/** True when the item exists in the team and belongs to one of `clientIds`. */
export async function isItemOfClients(
  q: Queryable,
  teamId: string,
  clientIds: string[],
  item: OwnedItem,
  id: unknown
): Promise<boolean> {
  if (clientIds.length === 0 || typeof id !== "string" || !UUID_SHAPE.test(id)) return false;
  const result = await q.query(`${OWNED_ITEM_SQL[item]} LIMIT 1`, [id, teamId, clientIds]);
  return result.rows.length > 0;
}

/** True when the caller is the account owner of the client this item belongs to. */
export async function isAccountOwnerOf(
  q: Queryable,
  scope: DiscussionScope,
  item: OwnedItem,
  id: string
): Promise<boolean> {
  return isItemOfClients(q, scope.teamId, await listOwnClientIds(q, scope), item, id);
}

export type AccountOwnerDecision =
  /** Not an account owner of anything: the Owner/Admin rule applies. */
  | { kind: "not_account_owner" }
  | { kind: "admin_only" }
  /** Not one of their clients, or no such item. The two are not told apart. */
  | { kind: "not_found" }
  | { kind: "allowed"; clientIds: string[] };

export async function decideAccountOwnerAccess(
  q: Queryable,
  teamId: string,
  userId: string,
  request: AccessRequest
): Promise<AccountOwnerDecision> {
  const clientIds = await listOwnClientIds(q, await resolveDiscussionScope(q, teamId, userId));
  if (clientIds.length === 0) return { kind: "not_account_owner" };

  const method = request.method.toUpperCase();
  for (const candidate of ACCOUNT_OWNER_RULES) {
    if (candidate.method !== method) continue;
    const match = candidate.pattern.exec(request.path);
    if (!match) continue;
    if (candidate.when && !candidate.when(request)) return { kind: "admin_only" };
    if (candidate.item) {
      const id = candidate.id ? candidate.id(request) : match[1];
      if (!(await isItemOfClients(q, teamId, clientIds, candidate.item, id))) return { kind: "not_found" };
    }
    const projectIds = candidate.projectIds?.(request);
    for (const projectId of Array.isArray(projectIds) ? new Set<unknown>(projectIds) : []) {
      if (!(await isItemOfClients(q, teamId, clientIds, "project", projectId))) return { kind: "not_found" };
    }
    return { kind: "allowed", clientIds };
  }
  return { kind: "admin_only" };
}

type ManagedItem = Extract<OwnedItem, "project" | "milestone" | "task" | "file">;

interface ProjectManagerRule {
  method: string;
  pattern: RegExp;
  item: ManagedItem;
  /** The only field the body may hold. The routes below also edit wording, dates and categories. */
  only?: string;
}

const managerRule = (method: string, path: string, item: ManagedItem, only?: string): ProjectManagerRule => ({
  method,
  pattern: route(path),
  item,
  only,
});

/** What a project manager can use, for the projects they manage: the visibility switches and the lists they are on. */
export const PROJECT_MANAGER_RULES: readonly ProjectManagerRule[] = [
  managerRule("GET", "/projects/:id", "project"),
  managerRule("PUT", "/projects/:id/portal", "project", "enabled"),
  managerRule("GET", "/projects/:id/milestones", "project"),
  managerRule("PUT", "/milestones/:id", "milestone", "visibility"),
  managerRule("GET", "/projects/:id/tasks", "project"),
  managerRule("PUT", "/tasks/:id", "task", "visibility"),
  managerRule("GET", "/projects/:id/files", "project"),
  managerRule("PUT", "/files/:id", "file", "visibility"),
];

// $1 = item id.
const PROJECT_OF_ITEM_SQL: Record<ManagedItem, string> = {
  project: `SELECT $1::uuid`,
  milestone: `SELECT project_id FROM client_portal_milestones WHERE id = $1::uuid`,
  task: `SELECT project_id FROM tasks WHERE id = $1::uuid`,
  file: `SELECT project_id FROM project_files WHERE id = $1::uuid`,
};

/** The project an item is in and its client, when `scope` is a project manager there and it has a live client. */
async function findManagedProject(
  q: Queryable,
  scope: DiscussionScope,
  item: ManagedItem,
  id: string
): Promise<{ projectId: string; clientId: string } | null> {
  if (!scope.isActiveMember || scope.isGuest || !scope.teamMemberId || !UUID_SHAPE.test(id)) return null;
  const result = await q.query(
    `SELECT p.id AS project_id, p.client_id
       FROM projects p
       JOIN clients c ON c.id = p.client_id AND c.deleted_at IS NULL
      WHERE p.id = (${PROJECT_OF_ITEM_SQL[item]})
        AND p.team_id = $2::uuid
        AND EXISTS (SELECT 1
                      FROM project_members pm
                      JOIN project_access_levels pal ON pal.id = pm.project_access_level_id
                     WHERE pm.project_id = p.id
                       AND pm.team_member_id = $3::uuid
                       AND pal.key = 'PROJECT_MANAGER')
      LIMIT 1`,
    [id, scope.teamId, scope.teamMemberId]
  );
  const row = result.rows[0];
  return row ? { projectId: row.project_id, clientId: row.client_id } : null;
}

export type StaffDecision =
  | Exclude<AccountOwnerDecision, { kind: "allowed" }>
  /** `managedProjectId` is set when they are let in as the manager of that project, not as an account owner. */
  | { kind: "allowed"; clientIds: string[]; managedProjectId?: string };

/** Decides for everybody who is not an Owner or Admin: first as an account owner, then as a project manager. */
export async function decideStaffAccess(
  q: Queryable,
  teamId: string,
  userId: string,
  request: AccessRequest
): Promise<StaffDecision> {
  const asOwner = await decideAccountOwnerAccess(q, teamId, userId, request);
  if (asOwner.kind === "allowed") return asOwner;

  const method = request.method.toUpperCase();
  for (const candidate of PROJECT_MANAGER_RULES) {
    if (candidate.method !== method) continue;
    const match = candidate.pattern.exec(request.path);
    if (!match) continue;
    const managed = await findManagedProject(q, await resolveDiscussionScope(q, teamId, userId), candidate.item, match[1]);
    if (!managed) return asOwner;
    if (candidate.only && Object.keys(request.body).some(field => field !== candidate.only)) return { kind: "admin_only" };
    // The project's client: a write is refused if the project has moved to another one by the time it is made.
    return { kind: "allowed", clientIds: [managed.clientId], managedProjectId: managed.projectId };
  }
  return asOwner;
}
