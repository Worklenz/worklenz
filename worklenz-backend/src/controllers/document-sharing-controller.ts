import { randomBytes } from "crypto";

import db from "../config/db";
import HandleExceptions from "../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import {
  DocumentScope,
  canManageDocument,
  canUseTeamDocs,
  isAuthorizedScope,
  lockDocumentTrees,
  rowScope,
  scopeClause,
} from "../services/project-documents/document-scope";
import { validateDocumentTree } from "../services/project-documents/project-document-content";
import { checkProjectRolePermission } from "../shared/project-role-permissions";
import { PROJECT_ROLE_PERMISSIONS } from "../shared/organization-permissions";
import { getProjectAccessForRequest } from "../shared/project-access";
import { isValidUuid } from "../shared/validation-helpers";
import ProjectDocumentsController, { isActionError } from "./project-documents-controller";
import WorklenzControllerBase from "./worklenz-controller-base";

export type SharePermission = "view" | "edit";

interface ShareRow {
  team_id: string;
  project_id: string | null;
  created_by: string | null;
  public_share_enabled: boolean;
  public_share_token: string | null;
  public_share_permission: SharePermission;
  public_share_expires_at: Date | string | null;
}

const SHARE_COLUMNS = `team_id, project_id, created_by, public_share_enabled,
  public_share_token, public_share_permission, public_share_expires_at`;

/** 256 bits, URL safe. */
export const createShareToken = (): string => randomBytes(32).toString("base64url");

const presentShare = (row: ShareRow) => ({
  enabled: row.public_share_enabled,
  token: row.public_share_enabled ? row.public_share_token : null,
  permission: row.public_share_permission,
  expires_at: row.public_share_expires_at ? new Date(row.public_share_expires_at).toISOString() : null,
});

const NOT_FOUND = "Document not found";
const NOT_ALLOWED = "Only the page author or a team manager can do this";

export default class DocumentSharingController extends WorklenzControllerBase {
  /** Reads the share row, or the error the caller should get instead. */
  private static async loadManaged(req: IWorkLenzRequest) {
    const result = await db.query(
      `SELECT ${SHARE_COLUMNS} FROM project_documents WHERE id = $1 AND deleted_at IS NULL`,
      [req.params.id]
    );
    const row = result.rows[0] as ShareRow | undefined;
    if (!row || !isAuthorizedScope(req, row)) return { error: NOT_FOUND, status: 404 as const };
    if (!canManageDocument(req.user, row.created_by)) return { error: NOT_ALLOWED, status: 403 as const };
    return { row };
  }

  @HandleExceptions()
  public static async getShare(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const found = await this.loadManaged(req);
    if (isActionError(found)) return res.status(found.status).send(new ServerResponse(false, null, found.error));
    return res.status(200).send(new ServerResponse(true, presentShare(found.row)));
  }

  @HandleExceptions()
  public static async updateShare(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { enabled, permission, expires_at: expiresAt } = req.body || {};
    if (typeof enabled !== "boolean") {
      return res.status(400).send(new ServerResponse(false, null, "Enabled must be a boolean"));
    }
    if (permission !== undefined && permission !== "view" && permission !== "edit") {
      return res.status(400).send(new ServerResponse(false, null, "Permission must be view or edit"));
    }
    const hasExpiry = expiresAt !== undefined;
    let expiry: Date | null = null;
    if (hasExpiry && expiresAt !== null) {
      expiry = typeof expiresAt === "string" ? new Date(expiresAt) : null;
      if (!expiry || Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()) {
        return res.status(400).send(new ServerResponse(false, null, "The expiry date must be in the future"));
      }
    }

    const found = await this.loadManaged(req);
    if (isActionError(found)) return res.status(found.status).send(new ServerResponse(false, null, found.error));

    // Turning sharing off destroys the token, so turning it on again never revives an old link.
    const result = await db.query(
      `UPDATE project_documents
       SET public_share_enabled = $2,
           public_share_token = CASE WHEN $2::boolean THEN COALESCE(public_share_token, $3) ELSE NULL END,
           public_share_permission = CASE WHEN $2::boolean THEN COALESCE($4, public_share_permission) ELSE 'view' END,
           public_share_expires_at = CASE
             WHEN NOT $2::boolean THEN NULL
             WHEN $5::boolean THEN $6::timestamptz
             ELSE public_share_expires_at
           END
       WHERE id = $1 AND deleted_at IS NULL AND project_id IS NOT DISTINCT FROM $7
       RETURNING ${SHARE_COLUMNS}`,
      [req.params.id, enabled, createShareToken(), permission ?? null, hasExpiry, expiry, found.row.project_id]
    );
    if (!result.rows[0]) return res.status(404).send(new ServerResponse(false, null, NOT_FOUND));
    return res.status(200).send(new ServerResponse(true, presentShare(result.rows[0] as ShareRow)));
  }

  @HandleExceptions()
  public static async regenerate(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const found = await this.loadManaged(req);
    if (isActionError(found)) return res.status(found.status).send(new ServerResponse(false, null, found.error));

    const result = await db.query(
      `UPDATE project_documents
       SET public_share_token = $2
       WHERE id = $1 AND deleted_at IS NULL AND public_share_enabled = TRUE
         AND project_id IS NOT DISTINCT FROM $3
       RETURNING ${SHARE_COLUMNS}`,
      [req.params.id, createShareToken(), found.row.project_id]
    );
    if (!result.rows[0]) {
      return res.status(400).send(new ServerResponse(false, null, "Public sharing is turned off for this page"));
    }
    return res.status(200).send(new ServerResponse(true, presentShare(result.rows[0] as ShareRow)));
  }

  /** The destination needs the same rights as creating a page there. */
  private static async checkDestination(req: IWorkLenzRequest, projectId: string | null) {
    if (!projectId) {
      return canUseTeamDocs(req.user) ? null : { error: NOT_ALLOWED, status: 403 as const };
    }
    const project = await db.query(`SELECT 1 FROM projects WHERE id = $1 AND team_id = $2`, [
      projectId,
      req.user?.team_id,
    ]);
    if (!project.rows[0]) return { error: "Project not found", status: 404 as const };
    const view = await checkProjectRolePermission(req.user?.id as string, projectId, PROJECT_ROLE_PERMISSIONS.VIEW_PROJECT);
    const access = await getProjectAccessForRequest(req, projectId);
    if (!view.allowed || !access.permissions.docs) {
      return { error: "You cannot add pages to that project", status: 403 as const };
    }
    return null;
  }

  /**
   * Moves a page and its subpages into a project, or out of one. The page becomes a top
   * level page in the destination, and public links are revoked because the audience changes.
   */
  @HandleExceptions()
  public static async move(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const documentId = req.params.id;
    const projectId = req.body?.project_id as string | null | undefined;
    if (projectId === undefined || (projectId !== null && !isValidUuid(projectId))) {
      return res.status(400).send(new ServerResponse(false, null, "Invalid project id"));
    }

    const found = await this.loadManaged(req);
    if (isActionError(found)) return res.status(found.status).send(new ServerResponse(false, null, found.error));
    if (found.row.project_id === projectId) {
      return res.status(400).send(new ServerResponse(false, null, "The page is already there"));
    }
    const denied = await this.checkDestination(req, projectId);
    if (denied) return res.status(denied.status).send(new ServerResponse(false, null, denied.error));

    const source: DocumentScope = rowScope(found.row, req);
    const destination: DocumentScope = { teamId: source.teamId, projectId };

    const moved = await ProjectDocumentsController.withTransaction(async client => {
      await lockDocumentTrees(client, source.teamId);
      const clause = scopeClause(source, 2);
      const root = await client.query(
        `SELECT id FROM project_documents
         WHERE id = $1 AND ${clause.sql} AND deleted_at IS NULL
         FOR UPDATE`,
        [documentId, clause.value]
      );
      if (!root.rows[0]) return { error: "The page was moved by someone else", status: 409 as const };

      const subtree = await client.query(
        `WITH RECURSIVE subtree AS (
           SELECT id, parent_id, deleted_at FROM project_documents WHERE id = $1
           UNION ALL
           SELECT child.id, child.parent_id, child.deleted_at
           FROM project_documents child
           INNER JOIN subtree ON child.parent_id = subtree.id
         )
         SELECT id, parent_id, deleted_at FROM subtree`,
        [documentId]
      );
      const rows = subtree.rows as Array<{ id: string; parent_id: string | null; deleted_at: Date | null }>;
      const ids = rows.map(row => row.id);

      // Only live pages count toward the depth limit; deleted subpages still move with
      // the tree (below) so their links are revoked, but they are not part of it.
      const destinationTree = await ProjectDocumentsController.loadTree(client, destination);
      const nextTree = validateDocumentTree([
        ...destinationTree,
        ...rows
          .filter(row => !row.deleted_at)
          .map(row => ({ id: row.id, parentId: row.id === documentId ? null : row.parent_id })),
      ]);
      if (!nextTree.ok) return { error: nextTree.error, status: 400 as const };

      const position = await ProjectDocumentsController.nextPosition(client, destination, null);
      // Deleted subpages move too, so a subtree never spans two scopes.
      await client.query(
        `UPDATE project_documents
         SET project_id = $2,
             parent_id = CASE WHEN id = $3 THEN NULL ELSE parent_id END,
             position = CASE WHEN id = $3 THEN $4 ELSE position END,
             public_share_enabled = FALSE,
             public_share_token = NULL,
             public_share_permission = 'view',
             public_share_expires_at = NULL,
             updated_by = $5,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ANY($1::uuid[])`,
        [ids, projectId, documentId, position, req.user?.id]
      );
      return { ids };
    });

    if (isActionError(moved)) return res.status(moved.status).send(new ServerResponse(false, null, moved.error));

    // Later presentation must follow the new scope, not the one the request was authorized for.
    req.standaloneDocs = projectId === null;
    const row = await ProjectDocumentsController.getDocumentRow(documentId);
    return res.status(200).send(new ServerResponse(true, {
      moved_ids: moved.ids,
      document: row ? await ProjectDocumentsController.presentDocument(row, req) : null,
    }));
  }
}
