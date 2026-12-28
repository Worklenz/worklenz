import { buildAssigneeScopeFilter, resolveAssigneeTaskScope } from "../shared/assignee-task-scope";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { IO } from "../shared/io";
import { SocketEvents } from "../socket.io/events";

import db from "../config/db";
import { humanFileSize, log_error, smallId } from "../shared/utils";
import { addAttachmentLinks, signAttachment } from "../shared/attachment-links";
import { ServerResponse } from "../models/server-response";
import {
  createPresignedUrlWithClient,
  createPresignedUploadUrl,
  copyObject,
  deleteObject,
  getAvatarKey,
  getKey,
  getRootDir,
  uploadBase64,
  uploadBuffer,
  getObjectSize,
} from "../shared/storage";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import path from "path";
import { randomUUID } from "crypto";

// Blocked extensions — kept in sync with frontend and validator middleware
const BLOCKED_EXTENSIONS = new Set([
  "exe",
  "bat",
  "cmd",
  "com",
  "pif",
  "scr",
  "vbs",
  "js",
  "jar",
  "app",
  "deb",
  "rpm",
  "dmg",
  "pkg",
  "sh",
  "ps1",
  "dll",
  "msi",
]);

// Maximum file size for presigned uploads (250 MB — Business plan ceiling)
const MAX_PRESIGN_FILE_SIZE_BYTES = 250 * 1024 * 1024;

// How long (ms) a pending presign record is considered valid before cleanup
const PRESIGN_EXPIRY_MS = 20 * 60 * 1000;

const sanitizeFileName = (fileName: string, extension: string): string => {
  const parsed = path.parse(fileName);
  const baseName = parsed.name || "file";
  const normalizedBase = baseName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const maxBaseLength = Math.max(
    1,
    255 - (extension ? extension.length + 1 : 0),
  );
  const trimmedBase = normalizedBase.slice(0, maxBaseLength);
  return extension ? `${trimmedBase}.${extension}` : trimmedBase;
};

export default class AttachmentController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async createTaskAttachment(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { file, file_name, task_id, project_id, size, type } = req.body;

    const q = `
      INSERT INTO task_attachments (name, task_id, team_id, project_id, uploaded_by, size, type)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, name, size, type, created_at;
    `;

    const result = await db.query(q, [
      file_name,
      task_id,
      req.user?.team_id,
      project_id,
      req.user?.id,
      size,
      type,
    ]);
    const [data] = result.rows;

    if (!data?.id) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Attachment upload failed"));
    }

    let s3Url: string | null = null;
    try {
      s3Url = await uploadBase64(
        file,
        getKey(req.user?.team_id as string, project_id, data.id, data.type),
      );
    } catch (error) {
      await db
        .query("DELETE FROM task_attachments WHERE id = $1;", [data.id])
        .catch(log_error);
      throw error;
    }

    if (!s3Url) {
      await db
        .query("DELETE FROM task_attachments WHERE id = $1;", [data.id])
        .catch(log_error);
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Attachment upload failed"));
    }

    // Bump task updated_at so "Updated X ago" reflects the new attachment
    await db.query(`UPDATE tasks SET updated_at = NOW() WHERE id = $1;`, [
      task_id,
    ]);

    data.size = humanFileSize(data.size);
    data.url = await signAttachment(
      getKey(req.user?.team_id as string, project_id, data.id, data.type),
      data.name,
    );

    // Emit event after DB updates and S3 upload are both fully completed
    AttachmentController.emitTaskAttachmentsUpdated(project_id, task_id);

    return res.status(200).send(new ServerResponse(true, data));
  }

  private static emitTaskAttachmentsUpdated(
    projectId?: string,
    taskId?: string,
  ) {
    if (!projectId || !taskId) return;
    try {
      IO.getInstance()
        ?.to(projectId)
        .emit(SocketEvents.TASK_ATTACHMENTS_UPDATED.toString(), taskId);
    } catch (e) {
      log_error(e);
    }
  }

  /**
   * Step 1 of the async upload flow for task attachments.
   *
   * Validates the file metadata, creates a pending DB record, and returns a
   * presigned URL the browser can use to PUT the file directly to S3/Azure.
   * No file bytes pass through Node.
   *
   * POST /api/v1/attachments/tasks/presign
   * Body: { task_id: string; filename: string; size: number; mime_type: string }
   */
  @HandleExceptions()
  public static async presignTaskAttachment(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { task_id, project_id, filename, size, mime_type } = req.body as {
      task_id?: string;
      project_id?: string;
      filename?: string;
      size?: number;
      mime_type?: string;
    };

    // --- Input validation ---
    if (!task_id || !project_id || !filename || !size || !mime_type) {
      return res
        .status(400)
        .send(
          new ServerResponse(
            false,
            null,
            "task_id, project_id, filename, size, and mime_type are required",
          ),
        );
    }

    const extension = path.extname(filename).replace(".", "").toLowerCase();

    if (!extension) {
      return res
        .status(400)
        .send(
          new ServerResponse(
            false,
            null,
            "A valid file extension is required.",
          ).withTitle("Upload failed!"),
        );
    }

    if (BLOCKED_EXTENSIONS.has(extension)) {
      return res
        .status(400)
        .send(
          new ServerResponse(
            false,
            null,
            `File type .${extension} is not allowed for security.`,
          ).withTitle("Upload blocked!"),
        );
    }

    if (size > MAX_PRESIGN_FILE_SIZE_BYTES) {
      return res
        .status(400)
        .send(
          new ServerResponse(
            false,
            null,
            "Max file size is 250 MB per file.",
          ).withTitle("Upload failed!"),
        );
    }

    // --- Auth & task/project ownership ---
    const userId = req.user?.id;
    const teamId = req.user?.team_id;

    if (!userId || !teamId) {
      return res
        .status(401)
        .send(new ServerResponse(false, null, "Authentication required"));
    }

    // Verify task exists and belongs to the user's team
    const taskResult = await db.query(
      `SELECT t.id, t.project_id, p.team_id
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       WHERE t.id = $1 AND p.team_id = $2`,
      [task_id, teamId],
    );

    if (!taskResult.rowCount) {
      return res
        .status(403)
        .send(
          new ServerResponse(
            false,
            null,
            "You cannot attach files to this task",
          ),
        );
    }

    // Use the project_id resolved from the database, not the client-supplied
    // value — trusting req.body.project_id here would let a caller pass a
    // path-traversal payload (e.g. "../otherTeamId/x") into the storage key.
    const verifiedProjectId = taskResult.rows[0].project_id;

    // --- Generate storage key and presigned URL ---
    const fileId = randomUUID();
    const cleanFileName = sanitizeFileName(filename, extension);
    const storageKey = getKey(teamId, verifiedProjectId, fileId, extension);

    const uploadUrl = await createPresignedUploadUrl(storageKey);

    if (!uploadUrl) {
      return res
        .status(500)
        .send(
          new ServerResponse(
            false,
            null,
            "Failed to generate upload URL. Please try again.",
          ),
        );
    }

    // --- Insert a pending record ---
    await db.query(
      `INSERT INTO task_attachments (id, name, size, type, task_id, project_id, team_id, uploaded_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending');`,
      [
        fileId,
        cleanFileName,
        size,
        extension,
        task_id,
        verifiedProjectId,
        teamId,
        userId,
      ],
    );

    return res.status(200).send(
      new ServerResponse(true, {
        file_id: fileId,
        upload_url: uploadUrl,
        expires_in: 900, // seconds
      }),
    );
  }

  /**
   * Step 2 of the async upload flow for task attachments.
   *
   * Called by the browser after it has finished PUTting the file to storage.
   * Verifies the object actually exists in storage.
   *
   * POST /api/v1/attachments/tasks/confirm
   * Body: { file_id: string; task_id: string }
   */
  @HandleExceptions()
  public static async confirmTaskAttachment(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { file_id, task_id } = req.body as {
      file_id?: string;
      task_id?: string;
    };

    if (!file_id || !task_id) {
      return res
        .status(400)
        .send(
          new ServerResponse(false, null, "file_id and task_id are required"),
        );
    }

    const userId = req.user?.id;
    const teamId = req.user?.team_id;

    if (!userId || !teamId) {
      return res
        .status(401)
        .send(new ServerResponse(false, null, "Authentication required"));
    }

    // Scoped to the request's task_id and team_id because the route middleware
    // only verifies access to body.task_id. Two attempts: the task can move, or a
    // parallel confirm can win, between the read and the update below.
    for (let attempt = 0; attempt < 2; attempt++) {
      const attachmentResult = await db.query(
        `SELECT ta.id, ta.name, ta.size, ta.type, ta.project_id, ta.team_id,
                ta.status, ta.created_at, t.project_id AS current_project_id
         FROM task_attachments ta
         JOIN tasks t ON t.id = ta.task_id
         WHERE ta.id = $1
           AND ta.team_id = $2
           AND ta.task_id = $3;`,
        [file_id, teamId, task_id],
      );

      if (!attachmentResult.rowCount) break;

      const attachment = attachmentResult.rows[0];

      // A retried confirm (lost response, double submit) must still succeed.
      // The first confirm may have failed after activating the row, so repeat
      // the follow-up work too. Both steps are safe to run twice.
      if (attachment.status === "active") {
        await AttachmentController.notifyTaskAttachmentAdded(
          attachment.current_project_id,
          task_id,
        );
        return AttachmentController.sendConfirmedAttachment(res, attachment);
      }

      // Verify the object actually exists in storage and read its real size —
      // the size on the attachment record at this point is still the
      // client-declared value from presign, which cannot be trusted since the
      // browser PUTs directly to storage and could have sent more (or less)
      // data than it claimed.
      const storageKey = getKey(
        attachment.team_id,
        attachment.project_id,
        attachment.id,
        attachment.type,
      );
      const actualSize = await getObjectSize(storageKey);

      if (actualSize === null) {
        // Clean up the pending record if file doesn't exist in storage (never delete an active row)
        await db.query(
          `DELETE FROM task_attachments
           WHERE id = $1 AND team_id = $2 AND task_id = $3 AND status = 'pending';`,
          [file_id, teamId, task_id],
        );
        return res
          .status(400)
          .send(
            new ServerResponse(
              false,
              null,
              "Upload verification failed. File not found in storage.",
            ),
          );
      }

      if (actualSize > MAX_PRESIGN_FILE_SIZE_BYTES) {
        // Uploaded object exceeds the size ceiling regardless of what was
        // declared at presign time — remove it from storage and reject.
        const deleted = await db.query(
          `DELETE FROM task_attachments
           WHERE id = $1 AND team_id = $2 AND task_id = $3 AND status = 'pending'
           RETURNING id;`,
          [file_id, teamId, task_id],
        );
        if (deleted.rowCount) {
          await deleteObject(storageKey);
        }
        return res
          .status(400)
          .send(
            new ServerResponse(
              false,
              null,
              "Max file size is 250 MB per file.",
            ).withTitle("Upload failed!"),
          );
      }

      // The task may have moved to another project while the file was
      // uploading. The storage key contains the project id, so copy first.
      const projectId = attachment.current_project_id;
      if (projectId !== attachment.project_id) {
        const destinationKey = getKey(
          attachment.team_id,
          projectId,
          attachment.id,
          attachment.type,
        );
        if (!(await copyObject(storageKey, destinationKey))) {
          return res
            .status(500)
            .send(
              new ServerResponse(
                false,
                null,
                "Failed to finish the upload. Please try again.",
              ),
            );
        }
      }

      // Flip to active with the storage-verified size. FOR SHARE waits for an
      // in-flight task move, so a task that moved again matches no row.
      const confirmResult = await db.query(
        `UPDATE task_attachments
         SET status = 'active', size = $1, project_id = $5
         WHERE id = $2
           AND team_id = $3
           AND task_id = $4
           AND status = 'pending'
           AND EXISTS (SELECT 1 FROM tasks WHERE id = $4 AND project_id = $5 FOR SHARE)
         RETURNING id;`,
        [actualSize, file_id, teamId, task_id, projectId],
      );

      if (!confirmResult.rowCount) continue;

      await AttachmentController.notifyTaskAttachmentAdded(projectId, task_id);

      return AttachmentController.sendConfirmedAttachment(res, {
        ...attachment,
        project_id: projectId,
        size: actualSize,
      });
    }

    return res
      .status(404)
      .send(new ServerResponse(false, null, "Attachment not found"));
  }

  private static async notifyTaskAttachmentAdded(
    projectId: string,
    taskId: string,
  ): Promise<void> {
    await db.query(`UPDATE tasks SET updated_at = NOW() WHERE id = $1;`, [
      taskId,
    ]);
    AttachmentController.emitTaskAttachmentsUpdated(projectId, taskId);
  }

  private static async sendConfirmedAttachment(
    res: IWorkLenzResponse,
    attachment: {
      id: string;
      name: string;
      size: number | string;
      type: string;
      team_id: string;
      project_id: string;
      created_at: string | Date;
    },
  ): Promise<IWorkLenzResponse> {
    const url = await signAttachment(
      getKey(
        attachment.team_id,
        attachment.project_id,
        attachment.id,
        attachment.type,
      ),
      attachment.name,
    );

    return res.status(200).send(
      new ServerResponse(true, {
        id: attachment.id,
        name: attachment.name,
        size: humanFileSize(Number(attachment.size)),
        type: attachment.type,
        url,
        created_at: attachment.created_at,
      }),
    );
  }

  @HandleExceptions()
  public static async createAvatarAttachment(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { type, buffer } = req.body;

    const s3Url = await uploadBuffer(
      buffer as Buffer,
      type,
      getAvatarKey(req.user?.id as string, type),
    );

    if (!s3Url)
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Avatar upload failed"));

    const q =
      "UPDATE users SET avatar_url = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING avatar_url, updated_at;";
    const result = await db.query(q, [
      req.user?.id,
      `${s3Url}?v=${smallId(4)}`,
    ]);
    const [data] = result.rows;
    if (!data)
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Avatar upload failed"));

    return res
      .status(200)
      .send(
        new ServerResponse(
          true,
          { url: data.avatar_url, updated_at: data.updated_at },
          "Avatar updated.",
        ),
      );
  }

  @HandleExceptions()
  public static async deleteAvatarAttachment(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const currentAvatarQuery = "SELECT avatar_url FROM users WHERE id = $1;";
    const currentAvatarResult = await db.query(currentAvatarQuery, [
      req.user?.id,
    ]);
    const currentAvatarUrl = currentAvatarResult.rows[0]?.avatar_url as
      | string
      | null;

    const q =
      "UPDATE users SET avatar_url = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING updated_at;";
    const result = await db.query(q, [req.user?.id]);
    const [data] = result.rows;

    if (!data)
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Avatar removal failed."));

    if (currentAvatarUrl) {
      const sanitizedUrl = currentAvatarUrl.split("?")[0];
      const fileExtension = path.extname(sanitizedUrl).replace(".", "");

      if (fileExtension) {
        const key = getAvatarKey(req.user?.id as string, fileExtension);
        void deleteObject(key);
      }
    }

    return res
      .status(200)
      .send(
        new ServerResponse(
          true,
          { url: null, updated_at: data.updated_at },
          "Avatar removed.",
        ),
      );
  }

  @HandleExceptions()
  public static async get(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `
      SELECT id,
             name,
             size,
             CONCAT($2::TEXT, '/', team_id, '/', project_id, '/', id, '.', type) AS key,
             type,
             created_at
      FROM task_attachments
      WHERE task_id = $1
        AND status = 'active';
    `;
    const result = await db.query(q, [
      req.params.id,
      getRootDir(),
    ]);

    for (const item of result.rows) item.size = humanFileSize(item.size);
    await addAttachmentLinks(result.rows);

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getByProjectId(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { size, offset } = this.toPaginationOptions(req.query, "name");
    // Use the project team's actual role rather than the session's potentially
    // stale role after a cross-team project access switch.
    const scope = await resolveAssigneeTaskScope(req.user?.id, req.params.id);
    const filter = buildAssigneeScopeFilter(scope, "task_attachments.task_id", 5);
    const scopeClause = filter.clause ? `AND ${filter.clause}` : "";

    const q = `
              SELECT ROW_TO_JSON(rec) AS attachments
              FROM (SELECT COUNT(*)                          AS total,
                          (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                            FROM (SELECT task_attachments.id,
                                        task_attachments.name,
                                        CONCAT((SELECT key FROM projects WHERE id = task_attachments.project_id), '-',
                                                (SELECT task_no FROM tasks WHERE id = task_attachments.task_id)) AS task_key,
                                        size,
                                        CONCAT($2::TEXT, '/', task_attachments.team_id, '/', task_attachments.project_id, '/',task_attachments.id,'.',type)                                                            AS key,
                                        task_attachments.type,
                                        task_attachments.created_at,
                                        t.name                                                                  AS task_name,
                                        (SELECT name FROM users WHERE id = task_attachments.uploaded_by)        AS uploader_name
                                  FROM task_attachments
                                          LEFT JOIN tasks t ON task_attachments.task_id = t.id
                                  WHERE task_attachments.project_id = $1 AND task_attachments.status = 'active' ${scopeClause}
                                  ORDER BY created_at DESC
                          LIMIT $3 OFFSET $4)t) AS data
                    FROM task_attachments
                            LEFT JOIN tasks t ON task_attachments.task_id = t.id
                    WHERE task_attachments.project_id = $1 AND task_attachments.status = 'active' ${scopeClause}) rec;
    `;
    const result = await db.query(q, [
      req.params.id,
      getRootDir(),
      size,
      offset,
      ...filter.params,
    ]);
    const [data] = result.rows;

    for (const item of data?.attachments.data || [])
      item.size = humanFileSize(item.size);
    await addAttachmentLinks(data?.attachments.data);

    return res
      .status(200)
      .send(
        new ServerResponse(
          true,
          data?.attachments || this.paginatedDatasetDefaultStruct,
        ),
      );
  }

  @HandleExceptions()
  public static async deleteById(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `DELETE
               FROM task_attachments
               WHERE id = $1
               RETURNING team_id, project_id, id, type, task_id;`;
    const result = await db.query(q, [req.params.id]);
    const [data] = result.rows;

    if (data) {
      const key = getKey(data.team_id, data.project_id, data.id, data.type);
      void deleteObject(key);
      AttachmentController.emitTaskAttachmentsUpdated(
        data.project_id,
        data.task_id,
      );
      // Bump task updated_at so "Updated X ago" reflects the removed attachment
      if (data.task_id)
        await db.query(`UPDATE tasks SET updated_at = NOW() WHERE id = $1;`, [
          data.task_id,
        ]);
    }

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async download(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT team_id, project_id, id, type
               FROM task_attachments
               WHERE id = $1
                 AND status = 'active';`;
    const result = await db.query(q, [req.query.id]);
    const [data] = result.rows;

    if (data) {
      const key = getKey(data.team_id, data.project_id, data.id, data.type);
      const url = await createPresignedUrlWithClient(
        key,
        req.query.file as string,
        3600,
        req.query.inline === "true",
      );
      return res
        .status(200)
        .send(new ServerResponse(true, { url, expires_in: 3600 }));
    }

    return res.status(200).send(new ServerResponse(true, null));
  }
}
