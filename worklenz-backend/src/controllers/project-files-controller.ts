import { randomUUID } from "crypto";
import path from "path";

import db from "../config/db";
import { IO } from "../shared/io";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import HandleExceptions from "../decorators/handle-exceptions";
import WorklenzControllerBase from "./worklenz-controller-base";
import {
  createPendingUploadUrl,
  createPresignedUrlWithClient,
  deleteObject,
  getKey,
  finishDirectUpload,
  getProjectFileStorageKey,
  objectExists,
  uploadBuffer,
} from "../shared/storage";
import { PORTAL_LINK_SECONDS, signPortalFile } from "../shared/private-portal-files";
import {
  getAllReplacementObjectKeys,
  getReplacementObjectKey,
} from "../shared/project-file-versions";
import { log_error } from "../shared/utils";
import {
  BLOCKED_EXTENSIONS,
  MAX_PRESIGN_FILE_SIZE_BYTES,
  ACTIVATE_WITHIN_MINUTES,
  PRESIGN_EXPIRY_MS,
  sanitizeDisplayName,
} from "../shared/project-file-rules";
import { actorFromSessionUser, logAuditEvent } from "../services/audit-log.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";

const ALLOWED_SORT_FIELDS: Record<string, string> = {
  name: "pf.name",
  size: "pf.size",
  created_at: "pf.created_at",
  uploaded_by: "u.name",
};

const MAX_PAGE_SIZE = 100;

export default class ProjectFilesController extends WorklenzControllerBase {
  /** Notify project-room clients that the files list changed so open Files tabs refresh live. */
  private static async emitProjectFilesUpdated(projectId?: string) {
    if (!projectId) return;
    try {
      const io = IO.getInstance();
      if (!io) {
        log_error(new Error(`PROJECT_FILES_UPDATED skipped: IO not initialized (project=${projectId})`));
        return;
      }
      const payload = { project_id: projectId };
      const roomSize = (await io.in(projectId).fetchSockets()).length;
      // Emit once, by stable event *name* (not numeric enum index), so FE/BE stay in sync
      // and clients don't receive duplicate invalidations per mutation.
      io.to(projectId).emit("PROJECT_FILES_UPDATED", payload);
      console.log(`[PROJECT_FILES_UPDATED] project=${projectId} roomSize=${roomSize}`);
    } catch (e) {
      log_error(e);
    }
  }

  @HandleExceptions()
  public static async upload(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;
    const file = req.file;
    const meta = req.projectFileMeta;

    if (!projectId || !file || !meta) {
      return res
        .status(400)
        .send(new ServerResponse(false, null, "Invalid upload request"));
    }

    const userId = req.user?.id;
    const teamId = req.user?.team_id;

    if (!userId || !teamId) {
      return res
        .status(401)
        .send(new ServerResponse(false, null, "Authentication required"));
    }

    const projectResult = await db.query(
      `SELECT p.team_id, o.id AS organization_id
       FROM projects p
       INNER JOIN teams team ON team.id = p.team_id
       LEFT JOIN organizations o ON o.user_id = team.user_id
       WHERE p.id = $1`,
      [projectId],
    );

    if (!projectResult.rowCount) {
      return res
        .status(404)
        .send(new ServerResponse(false, null, "Project not found"));
    }

    if (projectResult.rows[0].team_id !== teamId) {
      return res
        .status(403)
        .send(
          new ServerResponse(
            false,
            null,
            "You cannot upload files to this project",
          ),
        );
    }

    const fileId = randomUUID();
    const storageKey = getProjectFileStorageKey(
      teamId,
      projectId,
      fileId,
      meta.extension,
    );

    const uploadUrl = await uploadBuffer(
      file.buffer,
      file.mimetype || "application/octet-stream",
      storageKey,
    );

    if (!uploadUrl) {
      return res
        .status(500)
        .send(new ServerResponse(false, null, "File upload failed"));
    }

    try {
      const insertResult = await db.query(
        `INSERT INTO project_files (id, name, size, type, project_id, team_id, uploaded_by, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')
         RETURNING id, name, size, type, created_at, uploaded_by;`,
        [
          fileId,
          meta.cleanFileName,
          file.size,
          meta.extension,
          projectId,
          teamId,
          userId,
        ],
      );

      const [data] = insertResult.rows;

      // Non-fatal: the file row is already committed, so a failure here must not reach the catch
      // below, which deletes the stored object and would leave an active row without a file.
      const uploader = await db
        .query("SELECT name FROM users WHERE id = $1", [userId])
        .catch((error) => {
          log_error(error);
          return null;
        });
      const uploadedBy = uploader?.rows?.[0]?.name || "";

      void ProjectFilesController.emitProjectFilesUpdated(projectId);

      const project = projectResult.rows[0];
      if (project.organization_id && req.user) {
        logAuditEvent({
          organizationId: project.organization_id,
          teamId: project.team_id || null,
          actor: actorFromSessionUser(req.user),
          eventType: AUDIT_EVENT_TYPE.PROJECT_FILE_UPLOADED.id,
          description: `Uploaded file "${data.name}" to project`,
        });
      }

      return res.status(200).send(
        new ServerResponse(true, {
          ...data,
          uploaded_by: uploadedBy,
          // Expires. Later links come from the download route. Null, never an error, when none can be made.
          url: await signPortalFile(storageKey, data.name, PORTAL_LINK_SECONDS.staff),
        }),
      );
    } catch (error) {
      // Clean up uploaded object if DB insert fails
      log_error(error);
      void deleteObject(storageKey);
      return res
        .status(500)
        .send(new ServerResponse(false, null, "File upload failed"));
    }
  }

  @HandleExceptions()
  public static async list(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;
    const page = Math.max(parseInt((req.query.page as string) || "1", 10), 1);
    const size = Math.min(
      Math.max(parseInt((req.query.size as string) || "20", 10), 1),
      MAX_PAGE_SIZE,
    );
    const search = ((req.query.search as string) || "").trim();
    const sortParam = (
      (req.query.sort as string) || "created_at"
    ).toLowerCase();
    const sortField =
      ALLOWED_SORT_FIELDS[sortParam] || ALLOWED_SORT_FIELDS.created_at;
    const sortOrder =
      ((req.query.order as string) || "desc").toLowerCase() === "asc"
        ? "ASC"
        : "DESC";
    const offset = (page - 1) * size;

    // Build parameterized query — $1 is always projectId.
    // If search is provided, $2 is the ILIKE pattern, then LIMIT=$3/OFFSET=$4.
    // Without search, LIMIT=$2/OFFSET=$3.
    const params: Array<string | number> = [projectId];

    let searchClause = "";
    if (search) {
      params.push(`%${search}%`);
      searchClause = `AND pf.name ILIKE $${params.length}`;
    }

    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;

    const dataQuery = `
      SELECT pf.id,
             pf.name,
             pf.size,
             pf.type,
             pf.created_at,
             COALESCE(u.name, '') AS uploaded_by
      FROM project_files pf
      LEFT JOIN users u ON u.id = pf.uploaded_by
      WHERE pf.project_id = $1
        AND pf.status = 'active'
      ${searchClause}
      ORDER BY ${sortField} ${sortOrder}
      LIMIT $${limitParam}
      OFFSET $${offsetParam};
    `;

    const dataResult = await db.query(dataQuery, [...params, size, offset]);
    const files = dataResult.rows.map((item: any) => ({
      ...item,
      size: Number(item.size) || 0,
    }));

    const countQuery = `
      SELECT COUNT(*)::int AS total
      FROM project_files pf
      WHERE pf.project_id = $1
        AND pf.status = 'active'
      ${searchClause};
    `;

    const countResult = await db.query(countQuery, params);
    const total = countResult.rows?.[0]?.total || 0;

    const statsResult = await db.query(
      `SELECT COUNT(*)::int AS file_count, COALESCE(SUM(size), 0)::bigint AS storage_used
       FROM project_files
       WHERE project_id = $1
         AND status = 'active';`,
      [projectId],
    );

    const storageUsed = Number(statsResult.rows?.[0]?.storage_used || 0);
    const fileCount = Number(statsResult.rows?.[0]?.file_count || 0);

    return res.status(200).send(
      new ServerResponse(true, {
        files,
        total,
        storage_used: storageUsed,
        file_count: fileCount,
      }),
    );
  }

  @HandleExceptions()
  public static async download(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { projectId, fileId } = req.params;

    const result = await db.query(
      `SELECT id, name, size, type, project_id, team_id
       FROM project_files
       WHERE id = $1
         AND project_id = $2
         AND status = 'active';`,
      [fileId, projectId],
    );

    if (!result.rowCount) {
      return res
        .status(404)
        .send(new ServerResponse(false, null, "File not found"));
    }

    const file = result.rows[0];

    // Try the current key format first (files uploaded via the project files feature)
    // Format: {env}/{teamId}/projects/{projectId}/files/{fileId}.{ext}
    const newKey = getProjectFileStorageKey(
      file.team_id,
      file.project_id,
      file.id,
      file.type,
    );

    // Fall back to the legacy key format (files uploaded before the project files feature)
    // Format: {env}/{teamId}/{projectId}/{fileId}.{ext}
    const legacyKey = getKey(
      file.team_id,
      file.project_id,
      file.id,
      file.type,
    );

    // A replaced file (Client Portal versions) is served from its current version's own key.
    const replacementKey = await getReplacementObjectKey(file.id);
    const keyToUse = replacementKey ?? ((await objectExists(newKey)) ? newKey : legacyKey);

    const url = await createPresignedUrlWithClient(
      keyToUse,
      file.name,
      3600,
      req.query.inline === "true",
    );

    return res
      .status(200)
      .send(new ServerResponse(true, { url, expires_in: 3600 }));
  }

  @HandleExceptions()
  public static async delete(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { projectId, fileId } = req.params;

    const userId = req.user?.id;
    const teamId = req.user?.team_id;

    if (!userId || !teamId) {
      return res
        .status(401)
        .send(new ServerResponse(false, null, "Authentication required"));
    }

    // Collected before the delete: replacement versions cascade with the row, but their storage
    // objects have to be removed explicitly.
    const replacementKeys = await getAllReplacementObjectKeys(fileId);

    const result = await db.query(
      `DELETE FROM project_files
       WHERE id = $1
         AND project_id = $2
         AND team_id = $3
         AND status = 'active'
       RETURNING id, team_id, project_id, type;`,
      [fileId, projectId, teamId],
    );

    if (!result.rowCount) {
      return res
        .status(404)
        .send(new ServerResponse(false, null, "File not found"));
    }

    const file = result.rows[0];
    const storageKey = getProjectFileStorageKey(
      file.team_id,
      file.project_id,
      file.id,
      file.type,
    );

    void deleteObject(storageKey);
    replacementKeys.forEach((key) => void deleteObject(key));

    void ProjectFilesController.emitProjectFilesUpdated(projectId);

    return res
      .status(200)
      .send(new ServerResponse(true, null));
  }

  @HandleExceptions()
  public static async storage(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;

    const statsResult = await db.query(
      `SELECT COUNT(*)::int AS file_count, COALESCE(SUM(size), 0)::bigint AS used
       FROM project_files
       WHERE project_id = $1
         AND status = 'active';`,
      [projectId],
    );

    const used = Number(statsResult.rows?.[0]?.used || 0);
    const fileCount = Number(statsResult.rows?.[0]?.file_count || 0);

    return res
      .status(200)
      .send(new ServerResponse(true, { used, file_count: fileCount }));
  }

  /**
   * Step 1 of the async upload flow.
   *
   * Validates the file metadata, creates a pending DB record, and returns a
   * presigned URL the browser can use to PUT the file directly to S3/Azure.
   * No file bytes pass through Node.
   *
   * POST /api/v1/projects/:projectId/files/presign
   * Body: { filename: string; size: number; mime_type: string }
   */
  @HandleExceptions()
  public static async presign(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;
    const { filename, size, mime_type } = req.body as {
      filename?: string;
      size?: number;
      mime_type?: string;
    };

    // --- Input validation ---
    if (!projectId || !filename || !size || !mime_type) {
      return res
        .status(400)
        .send(new ServerResponse(false, null, "filename, size, and mime_type are required"));
    }

    const extension = path.extname(filename).replace(".", "").toLowerCase();

    if (!extension) {
      return res
        .status(400)
        .send(new ServerResponse(false, null, "A valid file extension is required.").withTitle("Upload failed!"));
    }

    if (BLOCKED_EXTENSIONS.has(extension)) {
      return res
        .status(400)
        .send(new ServerResponse(false, null, `File type .${extension} is not allowed for security.`).withTitle("Upload blocked!"));
    }

    if (size > MAX_PRESIGN_FILE_SIZE_BYTES) {
      return res
        .status(400)
        .send(new ServerResponse(false, null, "Max file size is 250 MB per file.").withTitle("Upload failed!"));
    }

    // --- Auth & project ownership ---
    const userId = req.user?.id;
    const teamId = req.user?.team_id;

    if (!userId || !teamId) {
      return res
        .status(401)
        .send(new ServerResponse(false, null, "Authentication required"));
    }

    const projectResult = await db.query(
      "SELECT team_id FROM projects WHERE id = $1",
      [projectId],
    );

    if (!projectResult.rowCount) {
      return res
        .status(404)
        .send(new ServerResponse(false, null, "Project not found"));
    }

    if (projectResult.rows[0].team_id !== teamId) {
      return res
        .status(403)
        .send(new ServerResponse(false, null, "You cannot upload files to this project"));
    }

    // --- Generate storage key and presigned URL ---
    const fileId = randomUUID();
    const cleanFileName = sanitizeDisplayName(filename, extension);
    const storageKey = getProjectFileStorageKey(teamId, projectId, fileId, extension);

    const uploadUrl = await createPendingUploadUrl(storageKey);

    if (!uploadUrl) {
      return res
        .status(500)
        .send(new ServerResponse(false, null, "Failed to generate upload URL. Please try again."));
    }

    // --- Insert a pending record so we can confirm it later ---
    // status = 'pending' means the browser hasn't finished uploading yet.
    await db.query(
      `INSERT INTO project_files
         (id, name, size, type, project_id, team_id, uploaded_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending');`,
      [fileId, cleanFileName, size, extension, projectId, teamId, userId],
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
   * Step 2 of the async upload flow.
   *
   * Called by the browser after it has finished PUTting the file to storage.
   * Verifies the object actually exists, then marks the DB record as active.
   *
   * POST /api/v1/projects/:projectId/files/confirm
   * Body: { file_id: string }
   */
  @HandleExceptions()
  public static async confirm(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;
    const { file_id } = req.body as { file_id?: string };

    if (!projectId || !file_id) {
      return res
        .status(400)
        .send(new ServerResponse(false, null, "file_id is required"));
    }

    const userId = req.user?.id;
    const teamId = req.user?.team_id;

    if (!userId || !teamId) {
      return res
        .status(401)
        .send(new ServerResponse(false, null, "Authentication required"));
    }

    // Fetch the pending record — must belong to this project and team. Uploads of clients are confirmed in
    // the Client Portal, which checks who uploaded them.
    const pendingResult = await db.query(
      `SELECT pf.id, pf.name, pf.size, pf.type, pf.project_id, pf.team_id,
              pf.uploaded_by, pf.created_at, o.id AS organization_id
       FROM project_files pf
       INNER JOIN projects p ON p.id = pf.project_id AND p.team_id = pf.team_id
       INNER JOIN teams team ON team.id = p.team_id
       LEFT JOIN organizations o ON o.user_id = team.user_id
       WHERE pf.id = $1
         AND pf.project_id = $2
         AND pf.team_id = $3
         AND pf.uploaded_by_side = 'team'
         AND pf.status = 'pending';`,
      [file_id, projectId, teamId],
    );

    if (!pendingResult.rowCount) {
      return res
        .status(404)
        .send(new ServerResponse(false, null, "Pending upload record not found"));
    }

    const record = pendingResult.rows[0];

    // Guard against stale presign records (e.g. browser never uploaded)
    const ageMs = Date.now() - new Date(record.created_at).getTime();
    if (ageMs > PRESIGN_EXPIRY_MS) {
      // The cleanup job removes the record together with what was uploaded.
      return res
        .status(410)
        .send(new ServerResponse(false, null, "Upload session expired. Please try again."));
    }

    // Verify the object actually landed in storage and read its real size.
    // The browser PUT directly to storage, so the client-reported `size` from
    // presign cannot be trusted — this HeadObject is the only authoritative
    // size check before we make the record visible.
    const storageKey = getProjectFileStorageKey(
      record.team_id,
      record.project_id,
      record.id,
      record.type,
    );

    const actualSize = await finishDirectUpload(storageKey, MAX_PRESIGN_FILE_SIZE_BYTES);

    if (actualSize === null) {
      return res
        .status(422)
        .send(new ServerResponse(false, null, "File not found in storage. The upload may have failed — please try again."));
    }

    // Reject uploads (finishDirectUpload removed the file) that exceeded the size limit despite a
    // smaller client-reported size at presign time.
    if (actualSize > MAX_PRESIGN_FILE_SIZE_BYTES) {
      await db.query("DELETE FROM project_files WHERE id = $1 AND status = 'pending'", [file_id]);
      return res
        .status(400)
        .send(new ServerResponse(false, null, "Max file size is 250 MB per file.").withTitle("Upload failed!"));
    }

    // Mark the record as active, persisting the actual storage size (not the
    // client-reported one). The UPDATE re-asserts team/project ownership as
    // defense-in-depth against any SELECT/UPDATE drift, and pulls the uploader
    // name via a sub-select to avoid a second round-trip.
    const confirmResult = await db.query(
      `UPDATE project_files pf
       SET status = 'active', size = $4
       WHERE pf.id = $1
         AND pf.team_id = $2
         AND pf.project_id = $3
         AND pf.status = 'pending'
         AND pf.created_at > clock_timestamp() - INTERVAL '${ACTIVATE_WITHIN_MINUTES} minutes'
       RETURNING pf.id, pf.name, pf.size, pf.type, pf.created_at,
                 COALESCE((SELECT name FROM users WHERE id = pf.uploaded_by), '') AS uploaded_by;`,
      [file_id, teamId, projectId, actualSize],
    );

    if (!confirmResult.rowCount) {
      return res
        .status(404)
        .send(new ServerResponse(false, null, "Pending upload record not found"));
    }

    const [data] = confirmResult.rows;

    void ProjectFilesController.emitProjectFilesUpdated(projectId);

    if (record.organization_id && req.user) {
      logAuditEvent({
        organizationId: record.organization_id,
        teamId: record.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: AUDIT_EVENT_TYPE.PROJECT_FILE_UPLOADED.id,
        description: `Uploaded file "${data.name}" to project`,
      });
    }

    return res.status(200).send(new ServerResponse(true, data));
  }
}
