import { Request, Response } from "express";
import { PoolClient } from "pg";

import db from "../config/db";
import HandleExceptions from "../decorators/handle-exceptions";
import { ServerResponse } from "../models/server-response";
import {
  SectionDocument,
  canUpdateDocumentContent,
  extractMentions,
  extractPlainText,
  readDocumentContent,
  validateDocumentContent,
} from "../services/project-documents/project-document-content";
import { keepOriginalVersion, recordVersion } from "../services/project-documents/document-versions";
import { teamCanUseFeature } from "../shared/entitlements/gates";
import ProjectDocumentsController, { isActionError } from "./project-documents-controller";
import WorklenzControllerBase from "./worklenz-controller-base";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UNAVAILABLE = "This link is not available";

interface PublicRow {
  id: string;
  team_id: string;
  title: string;
  content: unknown;
  updated_at: Date | string;
  public_share_permission: "view" | "edit";
}

/** One lookup for every way a link can stop working, so they are indistinguishable. */
const LIVE_LINK = `
  public_share_token = $1
  AND public_share_enabled = TRUE
  AND deleted_at IS NULL
  AND (public_share_expires_at IS NULL OR public_share_expires_at > CURRENT_TIMESTAMP)
`;
const PUBLIC_COLUMNS = "id, team_id, title, content, updated_at, public_share_permission";

/**
 * Anonymous readers get the text only. Mentioned people and tasks are returned as
 * unavailable: their names are workspace data that the link does not grant.
 */
const present = (row: PublicRow) => {
  const content = readDocumentContent(row.content);
  const members: Record<string, object> = {};
  const tasks: Record<string, object> = {};
  for (const mention of extractMentions(content)) {
    if (mention.type === "member") {
      members[mention.id] = { id: mention.id, name: null, avatar_url: null, unavailable: true };
    } else {
      tasks[mention.id] = {
        id: mention.id, name: null, task_key: null, status_name: null, status_color: null, unavailable: true,
      };
    }
  }
  return {
    title: row.title,
    content,
    permission: row.public_share_permission,
    updated_at: new Date(row.updated_at).toISOString(),
    mentions: { members, tasks },
  };
};

export default class PublicDocumentsController extends WorklenzControllerBase {
  private static async findLive(token: string, client?: PoolClient): Promise<PublicRow | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const sql = `SELECT ${PUBLIC_COLUMNS} FROM project_documents WHERE ${LIVE_LINK}${client ? " FOR UPDATE" : ""}`;
    const result = client ? await client.query(sql, [token]) : await db.query(sql, [token]);
    const row = result.rows[0] as PublicRow | undefined;
    if (!row || !(await teamCanUseFeature(row.team_id, "project_docs"))) return null;
    return row;
  }

  @HandleExceptions()
  public static async get(req: Request, res: Response): Promise<Response> {
    const row = await this.findLive(req.params.token);
    if (!row) return res.status(404).send(new ServerResponse(false, null, UNAVAILABLE));
    return res.status(200).send(new ServerResponse(true, present(row)));
  }

  @HandleExceptions()
  public static async update(req: Request, res: Response): Promise<Response> {
    const expected = req.body?.expected_updated_at;
    if (typeof expected !== "string" || Number.isNaN(Date.parse(expected))) {
      return res.status(400).send(new ServerResponse(false, null, "expected_updated_at is required"));
    }
    const hasTitle = req.body.title !== undefined;
    const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
    if (hasTitle && (!title || title.length > 500)) {
      return res.status(400).send(new ServerResponse(false, null, "A page title is required"));
    }
    let content: SectionDocument | undefined;
    if (req.body.content !== undefined) {
      const validated = validateDocumentContent(req.body.content);
      if (!validated.ok) return res.status(400).send(new ServerResponse(false, null, validated.error));
      content = validated.content;
    }

    const saved = await ProjectDocumentsController.withTransaction(async client => {
      // Locking the row makes revoking the link or its edit right take effect immediately.
      const current = await this.findLive(req.params.token, client);
      if (!current) return { error: UNAVAILABLE, status: 404 as const };
      if (current.public_share_permission !== "edit") {
        return { error: "This link allows viewing only", status: 403 as const };
      }
      if (new Date(current.updated_at).toISOString() !== new Date(expected).toISOString()) {
        return { conflict: current };
      }
      if (content) {
        if (!canUpdateDocumentContent(current.content, content)) {
          return { error: "This page uses a newer document format. Refresh before editing.", status: 400 as const };
        }
        const previous = await ProjectDocumentsController.loadMentionRefs(client, current.id);
        const known = new Set(
          [...previous, ...extractMentions(readDocumentContent(current.content))]
            .map(mention => `${mention.type}:${mention.id}`)
        );
        const next = extractMentions(content);
        if (next.some(mention => !known.has(`${mention.type}:${mention.id}`))) {
          return { error: "Mentions cannot be added from a public link", status: 400 as const };
        }
        // Only removals are possible here, so no one is ever notified.
        const stored = new Set(next.map(mention => `${mention.type}:${mention.id}`));
        await ProjectDocumentsController.replaceMentions(
          client,
          current.id,
          previous,
          previous.filter(mention => stored.has(`${mention.type}:${mention.id}`))
        );
      }
      await keepOriginalVersion(client, current.id);
      // An anonymous edit has no author; it is never credited to the last signed-in editor.
      const result = await client.query(
        `UPDATE project_documents
         SET title = COALESCE($2, title),
             content = COALESCE($3::jsonb, content),
             content_text = COALESCE($4, content_text),
             updated_by = NULL,
             public_edited_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING ${PUBLIC_COLUMNS}`,
        [
          current.id,
          hasTitle ? title : null,
          content ? JSON.stringify(content) : null,
          content ? extractPlainText(content) : null,
        ]
      );
      await recordVersion(client, current.id, { isPublicEdit: true });
      return { row: result.rows[0] as PublicRow };
    });

    if (isActionError(saved)) return res.status(saved.status).send(new ServerResponse(false, null, saved.error));
    if ("conflict" in saved) {
      return res.status(409).send(new ServerResponse(false, present(saved.conflict as PublicRow), "This page was updated by someone else"));
    }
    return res.status(200).send(new ServerResponse(true, present(saved.row)));
  }
}
