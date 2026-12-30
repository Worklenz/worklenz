import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import db from "../config/db";
import { ActiveSession, stepUpRequired } from "../services/client-portal-v2/sessions.service";
import { ClientSubjectRequest } from "../middlewares/client-subject-middleware";
import { clientCan } from "../shared/client-portal-permissions";
import { ServerResponse } from "../models/server-response";
import {
  uploadBase64,
  deleteObject,
  getClientPortalStorageKey,
  generateUniqueFilename,
  getFileExtension,
  ClientPortalStoragePurpose
} from "../shared/storage";
import { PORTAL_LINK_SECONDS, signPortalFile } from "../shared/private-portal-files";

// Extended request type for client portal
interface AuthenticatedClientRequest {
  clientId?: string;
  organizationId?: string;
  clientEmail?: string;
  clientSession?: ActiveSession | null;
  clientSubject?: ClientSubjectRequest["clientSubject"];
  body: any;
  params: any;
  query: any;
  user?: any;
}

/**
 * Whether an attachment (alias `a`) is a payment proof: uploaded as one, or sent as one with an invoice.
 * Uploads choose their own purpose, so the invoice's link counts too.
 */
const IS_PAYMENT_PROOF_SQL = `(COALESCE(a.purpose, '') = 'payment_proof' OR EXISTS (
          SELECT 1 FROM client_portal_invoices i
           WHERE i.client_id = a.client_id AND i.organization_team_id = a.organization_team_id
             AND i.payment_proof_url = a.file_url))`;

/** Payment proofs are billing details: people without billing access don't see that they exist. */
const visibleAttachmentsSql = (req: AuthenticatedClientRequest): string =>
  req.clientSubject && clientCan(req.clientSubject, "view_billing") ? "" : `AND NOT ${IS_PAYMENT_PROOF_SQL}`;

/** A link that works for a minute. The plain address in `file_url` only identifies the file. */
const fileLink = (row: { storage_key: string; original_name: string }) =>
  signPortalFile(row.storage_key, row.original_name, PORTAL_LINK_SECONDS.client);

const proofLocked = (res: IWorkLenzResponse) =>
  res
    .status(409)
    .json(new ServerResponse(false, { code: "PAYMENT_PROOF_LOCKED" }, "A payment proof cannot be deleted"));

export default class ClientPortalAttachmentController {

  // File upload with environment-based S3 storage and database tracking
  static async uploadFile(req: AuthenticatedClientRequest, res: IWorkLenzResponse) {
    try {
      const { clientId, organizationId } = req;
      const { fileData, fileName, fileType, purpose = "general" } = req.body;

      // Paying needs an email-code sign-in, so its proof is refused here too, before anything is stored.
      if (purpose === "payment_proof" && req.clientSession?.authMethod === "link") {
        const error = stepUpRequired();
        return res.status(error.status).json(new ServerResponse(false, { code: error.code }, error.message));
      }

      // Validate required fields
      if (!fileData || !fileName) {
        return res.status(400).json(new ServerResponse(false, null, "File data and filename are required"));
      }

      // Validate file size (assuming base64 data)
      const fileSizeBytes = Math.floor((fileData.length * 3) / 4);
      const maxSizeBytes = 10 * 1024 * 1024; // 10MB limit

      if (fileSizeBytes > maxSizeBytes) {
        return res.status(400).json(new ServerResponse(false, null, "File size exceeds 10MB limit"));
      }

      // Validate file type
      const allowedTypes = [
        "image/jpeg", "image/png", "image/gif", "image/webp",
        "application/pdf", "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "text/plain", "text/csv"
      ];

      if (!fileType || !allowedTypes.includes(fileType)) {
        return res.status(400).json(new ServerResponse(false, null, "File type not allowed"));
      }

      // Require a base64 data URL whose embedded MIME type is allowed
      const mimeMatch = typeof fileData === "string"
        ? fileData.match(/^data:([^;,]+)(?:;[^,]*)?;base64,/i)
        : null;
      if (!mimeMatch || !allowedTypes.includes(mimeMatch[1].toLowerCase())) {
        return res.status(400).json(new ServerResponse(false, null, "File type not allowed"));
      }

      // Generate unique filename with client prefix
      const uniqueFileName = generateUniqueFilename(fileName, "client");
      const fileExtension = getFileExtension(fileName);

      // Validate and normalize purpose to match database constraint
      // Database allows: 'request', 'chat', 'avatar', 'document', 'payment_proof', 'general'
      const allowedPurposes = ["request", "chat", "avatar", "document", "payment_proof", "general"];
      const normalizedPurpose = allowedPurposes.includes(purpose) ? purpose : "general";

      // Map purpose to storage purpose type
      const storagePurposeMap: Record<string, ClientPortalStoragePurpose> = {
        "request": "request-attachments",
        "chat": "chat-files",
        "avatar": "avatars",
        "document": "documents",
        "payment_proof": "payment-proofs",
        "general": "general"
      };

      const storagePurpose = storagePurposeMap[normalizedPurpose] || "general";

      // Generate storage key with environment-based directory structure
      // Structure: {env}/client-portal/{purpose}/{organizationId}/{clientId}/{filename}
      const storageKey = getClientPortalStorageKey(
        storagePurpose,
        organizationId as string,
        clientId as string,
        uniqueFileName
      );

      try {
        // Upload to storage using existing uploadBase64 function
        const fileUrl = await uploadBase64(fileData, storageKey);

        if (!fileUrl) {
          return res.status(500).json(new ServerResponse(false, null, "Failed to upload file to storage"));
        }

        // Save attachment record to database for tracking
        const insertQuery = `
          INSERT INTO client_portal_attachments (
            organization_team_id,
            client_id,
            original_name,
            storage_key,
            file_url,
            file_type,
            file_extension,
            file_size,
            purpose,
            uploaded_by_client_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING id, original_name, storage_key, file_url, file_type, file_extension, file_size, purpose, created_at
        `;

        const insertResult = await db.query(insertQuery, [
          organizationId,
          clientId,
          fileName,
          storageKey,
          fileUrl,
          fileType || "application/octet-stream",
          fileExtension,
          fileSizeBytes,
          normalizedPurpose,
          clientId
        ]);

        const attachment = insertResult.rows[0];

        return res.json(new ServerResponse(true, {
          id: attachment.id,
          // Identifies the file when it is sent on, for example as a payment proof. It does not open it.
          url: attachment.file_url,
          filename: uniqueFileName,
          originalName: attachment.original_name,
          fileType: attachment.file_type,
          fileExtension: attachment.file_extension,
          purpose: attachment.purpose,
          size: attachment.file_size,
          storageKey: attachment.storage_key,
          uploadedAt: attachment.created_at
        }, "File uploaded successfully"));
      } catch (uploadError) {
        console.error("Error uploading file to storage:", uploadError);
        return res.status(500).json(new ServerResponse(false, null, "Failed to upload file to storage"));
      }
    } catch (error) {
      console.error("Error uploading file:", error);
      return res.status(500).json(new ServerResponse(false, null, "Failed to upload file"));
    }
  }

  // Get attachments for a request
  static async getRequestAttachments(req: AuthenticatedClientRequest, res: IWorkLenzResponse) {
    try {
      const { requestId } = req.params;
      const { clientId, organizationId } = req;

      // Verify request belongs to client
      const requestCheck = await db.query(
        "SELECT id FROM client_portal_requests WHERE id = $1 AND client_id = $2 AND organization_team_id = $3",
        [requestId, clientId, organizationId]
      );

      if (requestCheck.rows.length === 0) {
        return res.status(404).json(new ServerResponse(false, null, "Request not found"));
      }

      const query = `
        SELECT 
          id,
          original_name,
          storage_key,
          file_type,
          file_extension,
          file_size,
          purpose,
          created_at
        FROM client_portal_attachments a
        WHERE request_id = $1 AND deleted_at IS NULL ${visibleAttachmentsSql(req)}
        ORDER BY created_at DESC
      `;

      const result = await db.query(query, [requestId]);
      const attachments = await Promise.all(result.rows.map(async (row: any) => ({
        id: row.id,
        originalName: row.original_name,
        url: await fileLink(row),
        fileType: row.file_type,
        fileExtension: row.file_extension,
        size: row.file_size,
        purpose: row.purpose,
        uploadedAt: row.created_at
      })));

      return res.json(new ServerResponse(true, attachments, "Attachments retrieved successfully"));
    } catch (error) {
      console.error("Error fetching request attachments:", error);
      return res.status(500).json(new ServerResponse(false, null, "Failed to retrieve attachments"));
    }
  }

  // Link attachments to a request (called after request creation)
  static async linkAttachmentsToRequest(req: AuthenticatedClientRequest, res: IWorkLenzResponse) {
    try {
      const { requestId } = req.params;
      const { attachmentIds } = req.body;
      const { clientId, organizationId } = req;

      if (!attachmentIds || !Array.isArray(attachmentIds) || attachmentIds.length === 0) {
        return res.status(400).json(new ServerResponse(false, null, "Attachment IDs are required"));
      }

      // Verify request belongs to client
      const requestCheck = await db.query(
        "SELECT id FROM client_portal_requests WHERE id = $1 AND client_id = $2 AND organization_team_id = $3",
        [requestId, clientId, organizationId]
      );

      if (requestCheck.rows.length === 0) {
        return res.status(404).json(new ServerResponse(false, null, "Request not found"));
      }

      // Update attachments to link them to the request
      const updateQuery = `
        UPDATE client_portal_attachments
        SET request_id = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = ANY($2::uuid[])
        AND client_id = $3
        AND organization_team_id = $4
        AND request_id IS NULL
        AND deleted_at IS NULL
        RETURNING id
      `;

      const result = await db.query(updateQuery, [requestId, attachmentIds, clientId, organizationId]);
      const linkedCount = result.rows.length;

      return res.json(new ServerResponse(true, {
        linkedCount,
        requestId
      }, `${linkedCount} attachment(s) linked to request`));
    } catch (error) {
      console.error("Error linking attachments to request:", error);
      return res.status(500).json(new ServerResponse(false, null, "Failed to link attachments"));
    }
  }

  // Delete an attachment
  static async deleteAttachment(req: AuthenticatedClientRequest, res: IWorkLenzResponse) {
    try {
      const { attachmentId } = req.params;
      const { clientId, organizationId } = req;

      // Get attachment details and verify ownership
      const attachmentQuery = await db.query(
        `SELECT id, storage_key, request_id, ${IS_PAYMENT_PROOF_SQL} AS is_payment_proof
         FROM client_portal_attachments a
         WHERE id = $1 AND client_id = $2 AND organization_team_id = $3 AND deleted_at IS NULL ${visibleAttachmentsSql(req)}`,
        [attachmentId, clientId, organizationId]
      );

      if (attachmentQuery.rows.length === 0) {
        return res.status(404).json(new ServerResponse(false, null, "Attachment not found"));
      }

      const attachment = attachmentQuery.rows[0];

      // The team needs a proof to match the payment, also after a newer one replaced it on the invoice.
      if (attachment.is_payment_proof) {
        return proofLocked(res);
      }

      // If attachment is linked to a request, check if request is still in pending status
      if (attachment.request_id) {
        const requestCheck = await db.query(
          "SELECT status FROM client_portal_requests WHERE id = $1",
          [attachment.request_id]
        );

        if (requestCheck.rows.length > 0 && requestCheck.rows[0].status !== "pending") {
          return res.status(400).json(new ServerResponse(false, null, "Cannot delete attachment from a processed request"));
        }
      }

      // Soft delete the attachment, unless it was sent as a payment proof since it was read above
      const deleted = await db.query(
        `UPDATE client_portal_attachments SET deleted_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND deleted_at IS NULL AND purpose <> 'payment_proof'
          RETURNING id`,
        [attachmentId]
      );
      if (deleted.rows.length === 0) return proofLocked(res);

      // Delete from S3
      try {
        await deleteObject(attachment.storage_key);
      } catch (deleteError) {
        console.error("Error deleting file from storage:", deleteError);
        // Continue even if S3 delete fails - the DB record is soft deleted
      }

      return res.json(new ServerResponse(true, null, "Attachment deleted successfully"));
    } catch (error) {
      console.error("Error deleting attachment:", error);
      return res.status(500).json(new ServerResponse(false, null, "Failed to delete attachment"));
    }
  }

  // Get client's unlinked attachments (for showing in file uploader before request submission)
  static async getUnlinkedAttachments(req: AuthenticatedClientRequest, res: IWorkLenzResponse) {
    try {
      const { clientId, organizationId } = req;
      const { purpose } = req.query;

      let query = `
        SELECT 
          id,
          original_name,
          storage_key,
          file_type,
          file_extension,
          file_size,
          purpose,
          created_at
        FROM client_portal_attachments a
        WHERE client_id = $1 
        AND organization_team_id = $2 
        AND request_id IS NULL 
        AND deleted_at IS NULL ${visibleAttachmentsSql(req)}
      `;

      const queryParams: any[] = [clientId, organizationId];

      // Validate purpose if provided
      if (purpose) {
        const allowedPurposes = ["request", "chat", "avatar", "document", "payment_proof", "general"];
        if (allowedPurposes.includes(purpose as string)) {
          query += ` AND purpose = $3`;
          queryParams.push(purpose);
        }
      }

      query += ` ORDER BY created_at DESC LIMIT 50`;

      const result = await db.query(query, queryParams);
      const attachments = await Promise.all(result.rows.map(async (row: any) => ({
        id: row.id,
        originalName: row.original_name,
        url: await fileLink(row),
        fileType: row.file_type,
        fileExtension: row.file_extension,
        size: row.file_size,
        purpose: row.purpose,
        uploadedAt: row.created_at
      })));

      return res.json(new ServerResponse(true, attachments, "Unlinked attachments retrieved successfully"));
    } catch (error) {
      console.error("Error fetching unlinked attachments:", error);
      return res.status(500).json(new ServerResponse(false, null, "Failed to retrieve attachments"));
    }
  }

  // Get attachment by ID
  static async getAttachment(req: AuthenticatedClientRequest, res: IWorkLenzResponse) {
    try {
      const { attachmentId } = req.params;
      const { clientId, organizationId } = req;

      const query = `
        SELECT 
          id,
          original_name,
          storage_key,
          file_type,
          file_extension,
          file_size,
          purpose,
          request_id,
          created_at
        FROM client_portal_attachments a
        WHERE id = $1 
        AND client_id = $2 
        AND organization_team_id = $3 
        AND deleted_at IS NULL ${visibleAttachmentsSql(req)}
      `;

      const result = await db.query(query, [attachmentId, clientId, organizationId]);

      if (result.rows.length === 0) {
        return res.status(404).json(new ServerResponse(false, null, "Attachment not found"));
      }

      const row = result.rows[0];
      const attachment = {
        id: row.id,
        originalName: row.original_name,
        url: await fileLink(row),
        fileType: row.file_type,
        fileExtension: row.file_extension,
        size: row.file_size,
        purpose: row.purpose,
        requestId: row.request_id,
        uploadedAt: row.created_at
      };

      return res.json(new ServerResponse(true, attachment, "Attachment retrieved successfully"));
    } catch (error) {
      console.error("Error fetching attachment:", error);
      return res.status(500).json(new ServerResponse(false, null, "Failed to retrieve attachment"));
    }
  }
}
