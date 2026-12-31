import db from "../../../config/db";
import { withTransaction } from "../../../services/client-contacts-service";
import {
  assertDiscussionMember,
  canAccessProjectForDiscussions,
  canOpenDiscussionFile,
  resolveDiscussionScope,
} from "../../../services/client-portal-v2/discussion-access";
import { PortalError, badRequest, notFound } from "../../../services/client-portal-v2/errors";
import {
  confirmFileVersion,
  confirmPortalFile,
  getFileDownloadUrl,
  listFileVersions,
  listPortalFiles,
  presignFileVersion,
  presignPortalFile,
  updatePortalFile,
} from "../../../services/client-portal-v2/files.service";
import {
  completeMilestone,
  createMilestone,
  deleteMilestone,
  listMilestones,
  updateMilestone,
} from "../../../services/client-portal-v2/milestones.service";
import {
  holdOwnProject,
  assignContactToProject,
  linkProjectToClient,
  removeContactFromProject,
} from "../../../services/client-portal-v2/project-core";
import {
  getPortalProject,
  getProjectAccess,
  getProjectOverview,
  listPortalProjects,
  publishProjectUpdate,
  setProjectPortal,
  updateProjectOverview,
} from "../../../services/client-portal-v2/projects.service";
import { isAccountOwnerOf, listOwnClientIds } from "../../../services/client-portal-v2/staff-access";
import { listPortalTasks, updatePortalTask } from "../../../services/client-portal-v2/tasks.service";
import { canViewClientTeam } from "../../../middlewares/validators/can-view-client-team-validator";
import { getProjectAccessForRequest } from "../../../shared/project-access";
import { TEAM_ROLE_NAMES } from "../../../shared/team-permissions";
import { asNumber, asString, bodyOf, ok, portalHandler, staffContext, uuidParam, visibleClientIds } from "./portal-http";

/**
 * Client Portal v2 admin: Portal Projects (list, switch, Overview, Client Access) and the
 * Milestones, Tasks and Files tabs of a project workspace.
 */
export default class PortalProjectsController {
  /** GET /portal/v2/projects - every workspace project with its portal switch, plus the stat row. */
  static list = portalHandler("Failed to load the projects", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(
      res,
      await listPortalProjects(teamId, {
        search: asString(req.query.search),
        organization_id: asString(req.query.organization_id),
        portal: asString(req.query.portal),
        has_client: asString(req.query.has_client),
        status: asString(req.query.status),
        phase: asString(req.query.phase),
        sort: asString(req.query.sort),
        order: asString(req.query.order),
        page: asNumber(req.query.page),
        limit: asNumber(req.query.limit),
      }, visibleClientIds(req))
    );
  });

  /** GET /portal/v2/projects/:projectId */
  static get = portalHandler("Failed to load the project", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await getPortalProject(db, teamId, uuidParam(req, "projectId")));
  });

  /** PUT /portal/v2/projects/:projectId/portal  body: { enabled } */
  static setPortal = portalHandler("Failed to change the Client Portal", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const { enabled } = bodyOf(req);
    if (typeof enabled !== "boolean") throw badRequest("enabled must be true or false", "INVALID_BODY");
    const result = await setProjectPortal({ teamId, projectId: uuidParam(req, "projectId"), enabled, actor, clientIds: visibleClientIds(req) });
    ok(
      res,
      result,
      enabled
        ? "Client Portal is on. Assigned users can see client-visible items only."
        : "Client access was revoked immediately."
    );
  });

  /** GET /portal/v2/projects/:projectId/overview */
  static overview = portalHandler("Failed to load the project overview", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await getProjectOverview(db, teamId, uuidParam(req, "projectId"), visibleClientIds(req)));
  });

  /** PUT /portal/v2/projects/:projectId/overview - client-facing fields; they appear on the client's next page load. */
  static saveOverview = portalHandler("Failed to save the project overview", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(
      res,
      await updateProjectOverview({
        teamId,
        projectId: uuidParam(req, "projectId"),
        patch: bodyOf(req),
        clientIds: visibleClientIds(req),
      }),
      "Saved. The client sees this on their next page load."
    );
  });

  /** POST /portal/v2/projects/:projectId/updates  body: { body } */
  static publishUpdate = portalHandler("Failed to publish the update", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    ok(
      res,
      await publishProjectUpdate({
        teamId,
        projectId: uuidParam(req, "projectId"),
        authorUserId: userId,
        authorName: actor.name,
        body: asString(bodyOf(req).body) ?? "",
        expectedClientId: bodyOf(req).expected_client_id as string | null | undefined,
        clientIds: visibleClientIds(req),
      }),
      "Update published",
      201
    );
  });

  /** GET /portal/v2/projects/:projectId/access */
  static access = portalHandler("Failed to load the client access", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    const projectId = uuidParam(req, "projectId");
    const view = await getProjectAccess(db, teamId, projectId);

    // Who else could be assigned is for the people who can assign; other eligible viewers get assigned users only.
    const access = await getProjectAccessForRequest(req, projectId);
    const canManageAssignments =
      access.teamRole === TEAM_ROLE_NAMES.OWNER ||
      access.teamRole === TEAM_ROLE_NAMES.ADMIN ||
      (await isAccountOwnerOf(db, await resolveDiscussionScope(db, teamId, userId), "project", projectId));
    // Checked again now that the view is read: an account owner's project may have moved to another client.
    if (!canManageAssignments && !(await canViewClientTeam(req, projectId))) throw notFound("Project");
    ok(res, canManageAssignments ? view : { ...view, assignable: [] });
  });

  /** POST /portal/v2/projects/:projectId/access  body: { user_id } */
  static assignUser = portalHandler("Failed to assign the user", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const projectId = uuidParam(req, "projectId");
    const userId = asString(bodyOf(req).user_id);
    if (!userId) throw badRequest("user_id is required", "MISSING_FIELDS");
    await withTransaction(async tx => {
      await holdOwnProject(tx, teamId, projectId, visibleClientIds(req));
      await assignContactToProject(tx, { teamId, contactId: userId, projectId, actor });
    });
    ok(res, await getProjectAccess(db, teamId, projectId), "Assigned");
  });

  /** DELETE /portal/v2/projects/:projectId/access/:userId - takes effect on the client's next request. */
  static removeUser = portalHandler("Failed to remove the access", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const projectId = uuidParam(req, "projectId");
    const contactId = uuidParam(req, "userId");
    await withTransaction(async tx => {
      await holdOwnProject(tx, teamId, projectId, visibleClientIds(req));
      await removeContactFromProject(tx, { teamId, contactId, projectId, actor });
    });
    ok(res, await getProjectAccess(db, teamId, projectId), "Access removed. It applies on the client's next request.");
  });

  /** POST /portal/v2/projects/:projectId/link-client  body: { organization_id } */
  static linkClient = portalHandler("Failed to link the client", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const projectId = uuidParam(req, "projectId");
    const clientId = asString(bodyOf(req).organization_id);
    if (!clientId) throw badRequest("organization_id is required", "MISSING_FIELDS");
    await withTransaction(tx => linkProjectToClient(tx, { teamId, projectId, clientId, actor }));
    ok(res, await getPortalProject(db, teamId, projectId), "Linked");
  });

  // ─── Milestones ───────────────────────────────────────────────────────────

  static milestones = portalHandler("Failed to load the milestones", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await listMilestones(db, teamId, uuidParam(req, "projectId")));
  });

  static createMilestone = portalHandler("Failed to create the milestone", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    ok(
      res,
      await createMilestone({
        teamId,
        projectId: uuidParam(req, "projectId"),
        userId,
        actor,
        body: bodyOf(req),
        clientIds: visibleClientIds(req),
      }),
      "Milestone added",
      201
    );
  });

  static updateMilestone = portalHandler("Failed to update the milestone", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    ok(
      res,
      await updateMilestone({
        teamId,
        milestoneId: uuidParam(req, "milestoneId"),
        actor,
        body: bodyOf(req),
        clientIds: visibleClientIds(req),
      })
    );
  });

  static completeMilestone = portalHandler("Failed to complete the milestone", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(
      res,
      await completeMilestone({
        teamId,
        milestoneId: uuidParam(req, "milestoneId"),
        completionNote: asString(bodyOf(req).completion_note),
        clientIds: visibleClientIds(req),
      }),
      "Milestone completed"
    );
  });

  static deleteMilestone = portalHandler("Failed to delete the milestone", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    await deleteMilestone({
      teamId,
      milestoneId: uuidParam(req, "milestoneId"),
      actor,
      clientIds: visibleClientIds(req),
    });
    ok(res, null, "Milestone deleted");
  });

  // ─── Tasks ────────────────────────────────────────────────────────────────

  static tasks = portalHandler("Failed to load the tasks", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(
      res,
      await listPortalTasks(teamId, uuidParam(req, "projectId"), {
        visibility: asString(req.query.visibility),
        search: asString(req.query.search),
        page: asNumber(req.query.page),
        limit: asNumber(req.query.limit),
      })
    );
  });

  /** PUT /portal/v2/tasks/:taskId - visibility, client wording and attached files. */
  static updateTask = portalHandler("Failed to update the task", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    const body = bodyOf(req);
    const task = await updatePortalTask({
      teamId,
      taskId: uuidParam(req, "taskId"),
      actor,
      userId,
      clientIds: visibleClientIds(req),
      managedProjectId: req.portalManagedProjectId,
      patch: {
        visibility: asString(body.visibility),
        client_title: asString(body.client_title),
        client_description: asString(body.client_description),
        attached_file_ids: Array.isArray(body.attached_file_ids)
          ? body.attached_file_ids.filter((id: unknown) => typeof id === "string")
          : undefined,
      },
    });
    ok(
      res,
      task,
      body.visibility === "internal" ? "Client access was removed immediately." : "Saved"
    );
  });

  // ─── Files ────────────────────────────────────────────────────────────────

  static files = portalHandler("Failed to load the files", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await listPortalFiles(db, teamId, uuidParam(req, "projectId"), asString(req.query.category)));
  });

  static presignFile = portalHandler("Failed to start the upload", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    const projectId = uuidParam(req, "projectId");
    const scope = await resolveDiscussionScope(db, teamId, userId);
    assertDiscussionMember(scope);
    if (!scope.isAdmin && !(await canAccessProjectForDiscussions(db, scope, projectId))) {
      throw notFound("Project");
    }
    const rawBody = bodyOf(req);
    // Project members who do not manage this client may only upload message attachments, always starting Internal Only.
    const managesFiles = scope.isAdmin || (await isAccountOwnerOf(db, scope, "project", projectId));
    const body = managesFiles ? rawBody : { ...rawBody, visibility: "internal" };
    ok(
      res,
      await presignPortalFile({
        teamId,
        projectId,
        uploader: { side: "team", userId, name: actor.name },
        body,
        // Staff who only attach a file to a discussion are not limited by client.
        clientIds: managesFiles && !scope.isAdmin ? await listOwnClientIds(db, scope) : null,
      })
    );
  });

  static confirmFile = portalHandler("Failed to finish the upload", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    const projectId = uuidParam(req, "projectId");
    const scope = await resolveDiscussionScope(db, teamId, userId);
    assertDiscussionMember(scope);
    if (!scope.isAdmin && !(await canAccessProjectForDiscussions(db, scope, projectId))) {
      throw notFound("Project");
    }
    const fileId = asString(bodyOf(req).file_id);
    if (!fileId) throw badRequest("file_id is required", "MISSING_FIELDS");
    ok(
      res,
      await confirmPortalFile({
        teamId,
        projectId,
        fileId,
        uploader: { side: "team", userId, name: actor.name },
        actor,
        enforceUploaderOnly: !scope.isAdmin,
      })
    );
  });

  static updateFile = portalHandler("Failed to update the file", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const body = bodyOf(req);
    ok(
      res,
      await updatePortalFile({
        teamId,
        fileId: uuidParam(req, "fileId"),
        actor,
        patch: { category: asString(body.category), visibility: asString(body.visibility) },
        clientIds: visibleClientIds(req),
      }),
      body.visibility === "internal" ? "Client access was removed immediately." : "Saved"
    );
  });

  static versions = portalHandler("Failed to load the versions", async (req, res) => {
    const { teamId } = staffContext(req);
    ok(res, await listFileVersions(db, teamId, uuidParam(req, "fileId")));
  });

  static presignVersion = portalHandler("Failed to start the upload", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    ok(
      res,
      await presignFileVersion({
        teamId,
        fileId: uuidParam(req, "fileId"),
        uploader: { side: "team", userId, name: actor.name },
        body: bodyOf(req),
      })
    );
  });

  static confirmVersion = portalHandler("Failed to finish the upload", async (req, res) => {
    const { teamId, actor } = staffContext(req);
    const versionId = asString(bodyOf(req).version_id);
    if (!versionId) throw badRequest("version_id is required", "MISSING_FIELDS");
    ok(
      res,
      await confirmFileVersion({
        teamId,
        fileId: uuidParam(req, "fileId"),
        versionId,
        actor,
        clientIds: visibleClientIds(req),
      })
    );
  });

  /**
   * GET /portal/v2/files/:fileId/download - any file for an Owner or Admin, and any file of their own
   * clients for an account owner. Other staff can open only the files attached to a discussion they can
   * read, and only the current version.
   */
  static download = portalHandler("Failed to create the download link", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    const fileId = uuidParam(req, "fileId");
    const version = asNumber(req.query.version);
    if (req.query.version !== undefined && (version === undefined || !Number.isInteger(version) || version < 1)) {
      throw new PortalError(400, "Invalid version", "INVALID_VERSION");
    }
    const scope = await resolveDiscussionScope(db, teamId, userId);
    assertDiscussionMember(scope);
    const ownsFile = !scope.isAdmin && (await isAccountOwnerOf(db, scope, "file", fileId));
    const opensAnyVersion = scope.isAdmin || ownsFile;
    if (!opensAnyVersion && !(await canOpenDiscussionFile(db, scope, fileId))) throw notFound("File");
    const link = await getFileDownloadUrl({ teamId, fileId, version: opensAnyVersion ? version : undefined });
    // The project may have moved to another client since the check above, and the link may open that client's version.
    if (ownsFile && !(await isAccountOwnerOf(db, scope, "file", fileId))) throw notFound("File");
    ok(res, link);
  });
}
