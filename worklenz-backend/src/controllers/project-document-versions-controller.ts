import db from "../config/db";
import HandleExceptions from "../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import { isAuthorizedScope, rowScope } from "../services/project-documents/document-scope";
import { keepOriginalVersion, recordVersion } from "../services/project-documents/document-versions";
import {
  extractMentions,
  extractPlainText,
  readDocumentContent,
} from "../services/project-documents/project-document-content";
import { isValidUuid } from "../shared/validation-helpers";
import ProjectDocumentsController, { DocumentRow, isActionError } from "./project-documents-controller";
import WorklenzControllerBase from "./worklenz-controller-base";

const VERSION_LIMIT = 100;

interface VersionRow {
  id: string;
  title: string;
  content?: unknown;
  is_public_edit: boolean;
  restored_from: Date | null;
  updated_at: Date;
  edited_by_name: string | null;
}

const VERSION_COLUMNS = "v.id, v.title, v.is_public_edit, v.restored_from, v.updated_at, u.name AS edited_by_name";

const present = (row: VersionRow) => ({
  id: row.id,
  title: row.title,
  edited_by_name: row.edited_by_name,
  is_public_edit: row.is_public_edit,
  restored_from: row.restored_from ? new Date(row.restored_from).toISOString() : null,
  updated_at: new Date(row.updated_at).toISOString(),
});

/** A page's history. Route middleware has already checked access to the page. */
export default class ProjectDocumentVersionsController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async list(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const page = await ProjectDocumentsController.getAuthorizedDocumentRow(req, req.params.id);
    if (!page) return res.status(404).send(new ServerResponse(false, null, "Document not found"));

    const result = await db.query(
      `SELECT ${VERSION_COLUMNS}
       FROM project_document_versions v
       LEFT JOIN users u ON u.id = v.edited_by
       WHERE v.document_id = $1
       ORDER BY v.updated_at DESC, v.created_at DESC
       LIMIT ${VERSION_LIMIT}`,
      [page.id]
    );
    return res.status(200).send(new ServerResponse(true, (result.rows as VersionRow[]).map(present)));
  }

  @HandleExceptions()
  public static async getById(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { id, versionId } = req.params;
    const page = isValidUuid(versionId)
      ? await ProjectDocumentsController.getAuthorizedDocumentRow(req, id)
      : null;
    if (!page) return res.status(404).send(new ServerResponse(false, null, "Version not found"));

    const result = await db.query(
      `SELECT ${VERSION_COLUMNS}, v.content
       FROM project_document_versions v
       LEFT JOIN users u ON u.id = v.edited_by
       WHERE v.id = $1 AND v.document_id = $2`,
      [versionId, page.id]
    );
    const row = result.rows[0] as VersionRow | undefined;
    if (!row) return res.status(404).send(new ServerResponse(false, null, "Version not found"));

    const content = readDocumentContent(row.content);
    const mentions = await ProjectDocumentsController.resolveMentions(
      page.id, rowScope(page, req), req.user, content, extractMentions(content)
    );
    return res.status(200).send(new ServerResponse(true, { ...present(row), content, mentions }));
  }

  @HandleExceptions()
  public static async restore(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { id, versionId } = req.params;
    const expected = req.body?.expected_updated_at;
    if (typeof expected !== "string" || Number.isNaN(Date.parse(expected))) {
      return res.status(400).send(new ServerResponse(false, null, "expected_updated_at is required"));
    }
    if (!isValidUuid(versionId)) {
      return res.status(404).send(new ServerResponse(false, null, "Version not found"));
    }

    const restored = await ProjectDocumentsController.withTransaction(async client => {
      const currentResult = await client.query(
        `SELECT id, team_id, project_id, content, updated_at
         FROM project_documents
         WHERE id = $1 AND deleted_at IS NULL
         FOR UPDATE`,
        [id]
      );
      const current = currentResult.rows[0] as DocumentRow | undefined;
      if (!current || !isAuthorizedScope(req, current)) {
        return { error: "Document not found", status: 404 as const };
      }
      if (new Date(current.updated_at).toISOString() !== new Date(expected).toISOString()) {
        return { error: "This page was updated by someone else", status: 409 as const };
      }

      const versionResult = await client.query(
        `SELECT title, content, updated_at
         FROM project_document_versions
         WHERE id = $1 AND document_id = $2`,
        [versionId, id]
      );
      const version = versionResult.rows[0] as VersionRow | undefined;
      if (!version) return { error: "Version not found", status: 404 as const };

      const content = readDocumentContent(version.content);
      // An older version must not downgrade the format of a page saved since.
      if (readDocumentContent(current.content).version === 2) content.version = 2;

      // These mentions were on this page before, so only deleted people and tasks are dropped.
      const next = extractMentions(content);
      const idsOf = (type: "member" | "task") => next.filter(m => m.type === type).map(m => m.id);
      const existing = next.length
        ? await client.query(
          `SELECT id FROM users WHERE id = ANY($1::uuid[])
           UNION ALL
           SELECT id FROM tasks WHERE id = ANY($2::uuid[])`,
          [idsOf("member"), idsOf("task")]
        )
        : { rows: [] };
      const found = new Set(existing.rows.map((row: { id: string }) => row.id));
      await ProjectDocumentsController.replaceMentions(
        client,
        id,
        await ProjectDocumentsController.loadMentionRefs(client, id),
        next.filter(mention => found.has(mention.id))
      );

      await keepOriginalVersion(client, id);
      await client.query(
        `UPDATE project_documents
         SET title = $2, content = $3::jsonb, content_text = $4, updated_by = $5,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [id, version.title, JSON.stringify(content), extractPlainText(content), req.user?.id]
      );
      await recordVersion(client, id, { restoredFrom: version.updated_at });
      return { id };
    });

    if (isActionError(restored)) {
      return res.status(restored.status).send(new ServerResponse(false, null, restored.error));
    }
    const row = await ProjectDocumentsController.getAuthorizedDocumentRow(req, id);
    if (!row) return res.status(404).send(new ServerResponse(false, null, "Document not found"));
    return res.status(200).send(new ServerResponse(true, await ProjectDocumentsController.presentDocument(row, req)));
  }
}
