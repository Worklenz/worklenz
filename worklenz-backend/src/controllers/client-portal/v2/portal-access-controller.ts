import db from "../../../config/db";
import { CLIENT_ROLE_DEFINITIONS } from "../../../shared/client-portal-permissions";
import { isSessionOwnerOrAdmin } from "../../../middlewares/client-portal-staff-access";
import { withTransaction } from "../../../services/client-contacts-service";
import { getPortalCounts } from "../../../services/client-portal-v2/counts.service";
import { resolveDiscussionScope } from "../../../services/client-portal-v2/discussion-access";
import { readClientSections, saveClientSections } from "../../../services/client-portal-v2/client-sections";
import { badRequest } from "../../../services/client-portal-v2/errors";
import { emitPortalSettingsUpdated } from "../../../services/client-portal-v2/notify.service";
import { addClient } from "../../../services/client-portal-v2/onboard.service";
import {
  deactivateOrganization,
  deleteOrganization,
  getDeletePreview,
  reactivateOrganization,
  restoreOrganization,
} from "../../../services/client-portal-v2/organization-lifecycle.service";
import {
  getOrganizationOverview,
  getOrganizationStats,
  listOrganizations,
} from "../../../services/client-portal-v2/organizations.service";
import {
  PortalSettingsV2Patch,
  getPortalSettingsV2,
  getSharedCounts,
  savePortalSettingsV2,
} from "../../../services/client-portal-v2/settings.service";
import { listShareRecipients, shareLink } from "../../../services/client-portal-v2/share-links.service";
import { listOwnClientIds } from "../../../services/client-portal-v2/staff-access";
import { listStaff } from "../../../services/client-portal-v2/staff";
import {
  assignClientUserProjects,
  deactivateClientUser,
  getClientUser,
  listClientUsers,
  reactivateClientUser,
  removeClientUser,
  resendClientInvitation,
  restoreClientAccount,
  updateClientUser,
} from "../../../services/client-portal-v2/users.service";
import { asNumber, asString, bodyOf, ok, portalHandler, staffContext, uuidParam, visibleClientIds } from "./portal-http";

/** The settings an open client portal shows the effect of. */
const CLIENT_FACING_SETTINGS = [
  "show_progress",
  "show_tasks",
  "show_files",
  "show_invoices",
  "admins_can_invite_users",
  "admins_can_remove_users",
] as const satisfies ReadonlyArray<keyof PortalSettingsV2Patch>;

/** An optional switch in a body: absent stays undefined, anything but a boolean is a 400. */
const optionalBoolean = (body: Record<string, any>, key: string): boolean | undefined => {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw badRequest(`${key} must be true or false`);
  return value;
};

/**
 * Client Portal v2 admin: roles, settings, organizations, client users and the Add Client wizard.
 * Every route sits behind login and the /portal gate (see staff-access.ts for what account owners can use).
 */
export default class PortalAccessController {
  /**
   * GET /portal/v2/me - how much of the Client Portal the signed-in person can use. Open to every member,
   * so the app knows whether to show the section.
   */
  static me = portalHandler("Failed to load your access", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    if (isSessionOwnerOrAdmin(req)) return ok(res, { access: "admin" });
    const clientIds = await listOwnClientIds(db, await resolveDiscussionScope(db, teamId, userId));
    return ok(res, { access: clientIds.length > 0 ? "account_owner" : "none" });
  });

  /** GET /portal/v2/counts - the three sidebar badges from one request. */
  static counts = portalHandler("Failed to load the counts", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    ok(res, await getPortalCounts(db, teamId, userId, visibleClientIds(req)));
  });

  /** GET /portal/v2/roles - the matrix the client API enforces, so Settings shows the real thing. */
  static roles = portalHandler("Failed to load the roles", async (_req, res) => {
    ok(res, CLIENT_ROLE_DEFINITIONS);
  });

  /** GET /portal/v2/staff - active workspace members for the pickers (primary contact, assignee). */
  static staff = portalHandler("Failed to load the team", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await listStaff(db, teamId));
  });

  /** GET /portal/v2/settings */
  static getSettings = portalHandler("Failed to load the portal settings", async (req, res) => {
    const { teamId } = staffContext(req);
    const [settings, shared] = await Promise.all([
      getPortalSettingsV2(db, teamId),
      getSharedCounts(db, teamId, visibleClientIds(req)),
    ]);
    ok(res, { settings, shared });
  });

  /** PUT /portal/v2/settings - one Save for all four sections; a partial body is fine. */
  static saveSettings = portalHandler("Failed to save the portal settings", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const patch = bodyOf(req) as PortalSettingsV2Patch;
    const settings = await withTransaction(tx => savePortalSettingsV2(tx, { teamId, actor, patch }));
    if (CLIENT_FACING_SETTINGS.some(key => patch[key] !== undefined)) void emitPortalSettingsUpdated(teamId, null);
    ok(res, { settings, shared: await getSharedCounts(db, teamId) }, "Settings saved");
  });

  /** GET /portal/v2/organizations */
  static organizations = portalHandler("Failed to load the clients", async (req, res) => {
    const { teamId } = staffContext(req);
    const clientIds = visibleClientIds(req);
    const filters = {
      search: asString(req.query.search),
      sort: asString(req.query.sort),
      order: asString(req.query.order),
      access: asString(req.query.access),
      deleted: asString(req.query.deleted) === "true",
      page: asNumber(req.query.page),
      limit: asNumber(req.query.limit),
    };
    const list = await listOrganizations(teamId, filters, clientIds);
    ok(res, { ...list, stats: await getOrganizationStats(db, teamId, clientIds) });
  });

  /** GET /portal/v2/organizations/:organizationId/delete-preview - what deleting would affect or be blocked by. */
  static deletePreview = portalHandler("Failed to prepare the delete", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await getDeletePreview(db, teamId, uuidParam(req, "organizationId")));
  });

  /**
   * DELETE /portal/v2/organizations/:organizationId - soft delete, restorable for 30 days.
   * body: { confirm_pending_approvals?, confirm_open_change_requests? }
   */
  static deleteOrganization = portalHandler("Failed to delete the client", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const body = bodyOf(req);
    ok(
      res,
      await deleteOrganization({
        teamId,
        organizationId: uuidParam(req, "organizationId"),
        actor,
        confirmPendingApprovals: body.confirm_pending_approvals === true,
        confirmOpenChangeRequests: body.confirm_open_change_requests === true,
      }),
      "Client deleted. Its users can no longer sign in."
    );
  });

  /** POST /portal/v2/organizations/:organizationId/restore  body: { new_name? } */
  static restoreOrganization = portalHandler("Failed to restore the client", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(
      res,
      await restoreOrganization({
        teamId,
        organizationId: uuidParam(req, "organizationId"),
        actor,
        newName: asString(bodyOf(req).new_name),
      }),
      "Client restored"
    );
  });

  /** POST /portal/v2/organizations/:organizationId/deactivate */
  static deactivateOrganization = portalHandler("Failed to deactivate the client", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(
      res,
      await deactivateOrganization({ teamId, organizationId: uuidParam(req, "organizationId"), actor }),
      "Client deactivated. Its users can no longer sign in."
    );
  });

  /** POST /portal/v2/organizations/:organizationId/reactivate */
  static reactivateOrganization = portalHandler("Failed to reactivate the client", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(
      res,
      await reactivateOrganization({ teamId, organizationId: uuidParam(req, "organizationId"), actor }),
      "Client reactivated"
    );
  });

  /** GET /portal/v2/organizations/:organizationId/overview - counts plus "Needs attention". */
  static organizationOverview = portalHandler("Failed to load the client", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    ok(res, await getOrganizationOverview(db, teamId, userId, uuidParam(req, "organizationId"), visibleClientIds(req)));
  });

  /** GET /portal/v2/organizations/:organizationId/sections - what this client sees, and the workspace's defaults. */
  static sections = portalHandler("Failed to load what the client sees", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await readClientSections(db, teamId, uuidParam(req, "organizationId")));
  });

  /** PUT /portal/v2/organizations/:organizationId/sections  body: { progress?, tasks?, files?, invoices? }, null = default */
  static saveSections = portalHandler("Failed to change what the client sees", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const clientId = uuidParam(req, "organizationId");
    const sections = await withTransaction(tx => saveClientSections(tx, { teamId, clientId, actor, body: bodyOf(req) }));
    void emitPortalSettingsUpdated(teamId, clientId);
    ok(res, sections, "Saved");
  });

  /** GET /portal/v2/client-users */
  static users = portalHandler("Failed to load the client users", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(
      res,
      await listClientUsers(teamId, {
        search: asString(req.query.search),
        organization_id: asString(req.query.organization_id),
        role: asString(req.query.role),
        status: asString(req.query.status),
        sort: asString(req.query.sort),
        order: asString(req.query.order),
        page: asNumber(req.query.page),
        limit: asNumber(req.query.limit),
      }, visibleClientIds(req))
    );
  });

  /** GET /portal/v2/client-users/:userId */
  static user = portalHandler("Failed to load the client user", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await getClientUser(db, teamId, uuidParam(req, "userId")));
  });

  /** PUT /portal/v2/client-users/:userId - name, email, phone, job title, role and the two access extras. */
  static updateUser = portalHandler("Failed to update the client user", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const body = bodyOf(req);
    ok(
      res,
      await updateClientUser({
        teamId,
        userId: uuidParam(req, "userId"),
        actor,
        asAccountOwner: visibleClientIds(req) !== null,
        patch: {
          name: asString(body.name),
          email: asString(body.email),
          phone: body.phone === null ? null : asString(body.phone),
          job_title: body.job_title === null ? null : asString(body.job_title),
          role: asString(body.role),
          can_approve: optionalBoolean(body, "can_approve"),
          sees_billing: optionalBoolean(body, "sees_billing"),
          confirm_last_admin: body.confirm_last_admin === true,
          confirm_pending_approvals: body.confirm_pending_approvals === true,
        },
      }),
      "Saved. A role change applies on the user's next authorization check."
    );
  });

  /** PUT /portal/v2/client-users/:userId/projects  body: { project_ids } */
  static assignProjects = portalHandler("Failed to assign projects", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const { project_ids } = bodyOf(req);
    if (!Array.isArray(project_ids) || project_ids.some(id => typeof id !== "string")) {
      throw badRequest("project_ids must be a list of project ids", "INVALID_PROJECTS");
    }
    ok(
      res,
      await assignClientUserProjects({ teamId, userId: uuidParam(req, "userId"), projectIds: project_ids, actor }),
      "Saved. Removed access applies on the client's next request."
    );
  });

  /** POST /portal/v2/client-users/:userId/resend */
  static resend = portalHandler("Failed to resend the invitation", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    const result = await resendClientInvitation({
      teamId,
      userId: uuidParam(req, "userId"),
      invitedBy: userId,
      actor,
      delivery: bodyOf(req).delivery === "link" ? "link" : "email",
    });
    ok(res, result, "Invitation resent. The link is valid for 7 days.");
  });

  /** POST /portal/v2/client-users/:userId/deactivate */
  static deactivate = portalHandler("Failed to deactivate the client user", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(
      res,
      await deactivateClientUser({
        teamId,
        userId: uuidParam(req, "userId"),
        actor,
        confirmLastAdmin: bodyOf(req).confirm_last_admin === true,
        confirmPendingApprovals: bodyOf(req).confirm_pending_approvals === true,
      }),
      "Deactivated. Their next request fails and they are signed out."
    );
  });

  /** POST /portal/v2/client-users/:userId/reactivate - restores the status they held before. */
  static reactivate = portalHandler("Failed to reactivate the client user", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(res, await reactivateClientUser({ teamId, userId: uuidParam(req, "userId"), actor }), "Reactivated");
  });

  /** POST /portal/v2/client-users/:userId/restore-account - a person who deleted their own account, inside the 30-day window. */
  static restoreAccount = portalHandler("Failed to restore the account", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(res, await restoreClientAccount({ teamId, userId: uuidParam(req, "userId"), actor }), "Account restored");
  });

  /** DELETE /portal/v2/client-users/:userId - their comments and approvals stay in history. */
  static remove = portalHandler("Failed to remove the client user", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    await removeClientUser({
      teamId,
      userId: uuidParam(req, "userId"),
      actor,
      confirmLastAdmin: bodyOf(req).confirm_last_admin === true,
      confirmPendingApprovals: bodyOf(req).confirm_pending_approvals === true,
    });
    ok(res, null, "Removed");
  });

  /** POST /portal/v2/share-links - a sign-in link for one person, or a record that a message was prepared. */
  static shareLink = portalHandler("Failed to create the link", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(res, await shareLink({ teamId, actor, body: bodyOf(req) }), null, 201);
  });

  /** GET /portal/v2/share-links/recipients?client_id&target_type&target_id */
  static shareRecipients = portalHandler("Failed to load the people", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(res, await listShareRecipients({ teamId, senderName: actor.name, query: req.query }));
  });

  /** POST /portal/v2/add-client - the two-method Add Client wizard, finished in one transaction. */
  static addClient = portalHandler("Failed to add the client", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    const body = bodyOf(req);
    const result = await addClient({
      teamId,
      invitedBy: userId,
      actor,
      clientIds: visibleClientIds(req),
      body: {
        method: body.method,
        organization_id: asString(body.organization_id),
        organization_name: asString(body.organization_name),
        first_name: asString(body.first_name) ?? "",
        last_name: asString(body.last_name),
        email: asString(body.email) ?? "",
        phone: asString(body.phone),
        job_title: asString(body.job_title),
        role: asString(body.role),
        can_approve: body.can_approve,
        sees_billing: body.sees_billing,
        project_ids: Array.isArray(body.project_ids) ? body.project_ids.filter((id: unknown) => typeof id === "string") : [],
        send_invitation: body.send_invitation !== false,
        account_owner_id: body.account_owner_id,
      },
    });
    ok(res, result, "Client added", 201);
  });
}
