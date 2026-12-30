import path from "path";
import crypto from "crypto";
import fs from "fs/promises";
import {
  CopyObjectCommand,
  CopyObjectCommandInput,
  DeleteObjectCommand,
  DeleteObjectCommandInput,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  PutObjectCommandInput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  BlobServiceClient,
  StorageSharedKeyCredential,
  ContainerClient,
  BlockBlobClient,
  generateBlobSASQueryParameters,
  BlobSASPermissions,
} from "@azure/storage-blob";
// Import mime type library
const mimeTypes = require("mime");
import db from "../config/db";
import { isProduction, isTestServer, log_error } from "./utils";
import {
  AZURE_STORAGE_ACCOUNT_KEY,
  AZURE_STORAGE_ACCOUNT_NAME,
  AZURE_STORAGE_CONTAINER,
  AZURE_STORAGE_URL,
  BUCKET,
  S3_ENDPOINT,
  S3_URL,
  STORAGE_LOCAL_URL,
  STORAGE_PROVIDER,
} from "./constants";
import {presignS3Client, s3Client} from "./s3-client";
import { getJwtSecret } from "./jwt-secret";

// Log the storage configuration
console.log(`Storage provider initialized: ${STORAGE_PROVIDER}`);
console.log(`Using endpoint: ${S3_ENDPOINT || "AWS default"}`);
console.log(`Bucket: ${BUCKET}`);

// Initialize Azure Blob Storage Client
let azureBlobServiceClient: BlobServiceClient | null = null;
let azureContainerClient: ContainerClient | null = null;

if (STORAGE_PROVIDER === "azure") {
  try {
    if (!AZURE_STORAGE_ACCOUNT_NAME || !AZURE_STORAGE_ACCOUNT_KEY) {
      console.error("Azure Blob Storage credentials are missing");
    } else {
      const sharedKeyCredential = new StorageSharedKeyCredential(
        AZURE_STORAGE_ACCOUNT_NAME,
        AZURE_STORAGE_ACCOUNT_KEY,
      );

      azureBlobServiceClient = new BlobServiceClient(
        `https://${AZURE_STORAGE_ACCOUNT_NAME}.blob.core.windows.net`,
        sharedKeyCredential,
      );

      const containerName = AZURE_STORAGE_CONTAINER || "worklenz";
      azureContainerClient =
        azureBlobServiceClient.getContainerClient(containerName);

      console.log("Azure Blob Storage initialized");
    }
  } catch (error) {
    console.error("Failed to initialize Azure Blob Storage:", error);
  }
}

export function getRootDir() {
  if (isTestServer()) return "test-server";
  if (isProduction()) return "secure";
  return "local-server";
}

export function getKey(
  teamId: string,
  projectId: string,
  attachmentId: string,
  type: string,
) {
  const keyPath = path
    .join(getRootDir(), teamId, projectId, `${attachmentId}.${type}`)
    .replace(/\\/g, "/");

  return keyPath;
}

export function getProjectFileStorageKey(
  teamId: string,
  projectId: string,
  fileId: string,
  extension: string,
) {
  // Uses getRootDir() so project files land under the same root prefix as task
  // attachments (e.g. "secure/{teamId}/projects/..."). This ensures
  // calculateStorage(teamId) in the admin-center controller picks up project
  // files automatically without any additional changes to that controller.
  const keyPath = path
    .join(
      getRootDir(),
      teamId,
      "projects",
      projectId,
      "files",
      `${fileId}.${extension}`,
    )
    .replace(/\\/g, "/");

  return keyPath;
}

export function getTaskAttachmentKey(
  teamId: string,
  projectId: string,
  taskId: string,
  commentId: string,
  attachmentId: string,
  type: string,
) {
  const keyPath = path
    .join(
      getRootDir(),
      teamId,
      projectId,
      taskId,
      commentId,
      `${attachmentId}.${type}`,
    )
    .replace(/\\/g, "/");

  return keyPath;
}

export function getProjectCommentAttachmentKey(
  teamId: string,
  projectId: string,
  attachmentId: string,
  type: string,
) {
  // Comment attachments are uploaded before the comment row exists (the
  // frontend uploads first, then sends the message with the resulting URL),
  // so this is keyed by a generated attachment id rather than a comment id.
  const keyPath = path
    .join(
      getRootDir(),
      teamId,
      projectId,
      "comments",
      `${attachmentId}.${type}`,
    )
    .replace(/\\/g, "/");

  return keyPath;
}

/**
 * Object key for async task-export artifacts (ZIP/CSV) stored for download.
 */
export function getTaskExportStorageKey(
  teamId: string,
  projectId: string,
  jobId: string,
  extension: string,
) {
  const safeExt = (extension || "zip").replace(/^\./, "");
  const keyPath = path
    .join(
      getRootDir(),
      teamId,
      "projects",
      projectId,
      "task-exports",
      `${jobId}.${safeExt}`,
    )
    .replace(/\\/g, "/");

  return keyPath;
}

/**
 * Object key for async Audit Log CSV export artifacts (Audit log spec, task 5.2) -
 * mirrors getTaskExportStorageKey's shape, scoped by organization instead of project since
 * the Audit Log itself is organization-wide (see the scope note in
 * database/pg-migrations/1791193625587_create-audit-events-table.js).
 */
export function getAuditLogExportStorageKey(organizationId: string, jobId: string) {
  const keyPath = path
    .join(
      getRootDir(),
      "organizations",
      organizationId,
      "audit-log-exports",
      `${jobId}.csv`,
    )
    .replace(/\\/g, "/");

  return keyPath;
}

export function getAvatarKey(userId: string, type: string) {
  const keyPath = path
    .join("avatars", getRootDir(), `${userId}.${type}`)
    .replace(/\\/g, "/");

  return keyPath;
}

export function getClientPortalLogoKey(teamId: string, type: string) {
  const keyPath = path
    .join("client-portal-logos", getRootDir(), `${teamId}.${type}`)
    .replace(/\\/g, "/");

  return keyPath;
}

export function getOrganizationLogoKey(
  organizationId: string,
  fileExtension: string,
) {
  const keyPath = path
    .join(
      "organization-logos",
      getRootDir(),
      `${organizationId}.${fileExtension}`,
    )
    .replace(/\\/g, "/");

  return keyPath;
}

/**
 * Get the environment prefix for client portal storage
 * Uses explicit environment names: prod, uat, dev
 * @returns Environment prefix string
 */
export function getEnvironmentPrefix(): string {
  if (isProduction()) return "prod";
  if (isTestServer()) return "uat";
  return "dev";
}

/**
 * Client Portal Storage Purposes
 */
export type ClientPortalStoragePurpose =
  | "request-attachments"
  | "ticket-attachments"
  | "chat-files"
  | "avatars"
  | "service-images"
  | "documents"
  | "payment-proofs"
  | "general";

/**
 * Generate a storage key for client portal files with environment-based directories
 * All files are stored under organizations/{organizationId}/client-portal/{purpose}/...
 * This structure allows easy tracking of storage usage per organization/team
 *
 * Structure: {env}/organizations/{organizationId}/client-portal/{purpose}/{...pathSegments}
 *
 * @param purpose - The purpose/category of the file (request-attachments, chat-files, etc.)
 * @param organizationId - The organization team ID
 * @param pathSegments - Additional path segments (e.g., clientId, requestId, filename)
 * @returns Full storage key path
 *
 * @example
 * // For request attachment:
 * getClientPortalStorageKey("request-attachments", "org-123", "client-456", "file.pdf")
 * // Returns: "prod/organizations/org-123/client-portal/request-attachments/client-456/file.pdf"
 *
 * // For payment proof:
 * getClientPortalStorageKey("payment-proofs", "org-123", "client-456", "proof.jpg")
 * // Returns: "prod/organizations/org-123/client-portal/payment-proofs/client-456/proof.jpg"
 */
export function getClientPortalStorageKey(
  purpose: ClientPortalStoragePurpose,
  organizationId: string,
  ...pathSegments: string[]
): string {
  const env = getEnvironmentPrefix();

  // All client portal files are stored under organizations/{orgId}/client-portal/{purpose}/
  // This allows easy tracking of storage usage per organization/team
  const keyPath = path
    .join(
      env,
      "organizations",
      organizationId,
      "client-portal",
      purpose,
      ...pathSegments,
    )
    .replace(/\\/g, "/");

  return keyPath;
}

/**
 * Generate a unique filename for client portal uploads
 * Format: {prefix}_{timestamp}_{randomId}.{extension}
 *
 * @param originalFilename - Original filename with extension
 * @param prefix - Optional prefix (e.g., "client", "request")
 * @returns Unique filename
 */
export function generateUniqueFilename(
  originalFilename: string,
  prefix = "file",
): string {
  const extension = originalFilename
    .substring(originalFilename.lastIndexOf(".") + 1)
    .toLowerCase();
  const timestamp = Date.now();
  const randomId = Math.random().toString(36).substring(2, 11);
  return `${prefix}_${timestamp}_${randomId}.${extension}`;
}

/**
 * Extract file extension from filename (without dot)
 * @param filename - Filename with extension
 * @returns Extension without dot, lowercase
 */
export function getFileExtension(filename: string): string {
  const lastDot = filename.lastIndexOf(".");
  if (lastDot === -1) return "";
  return filename.substring(lastDot + 1).toLowerCase();
}

async function uploadBufferToS3(
  buffer: Buffer,
  type: string,
  location: string,
): Promise<string | null> {
  try {
    const bucketParams: PutObjectCommandInput = {
      Bucket: BUCKET,
      Key: location,
      Body: buffer,
      ContentEncoding: "base64",
      ContentType: type,
    };

    await s3Client.send(new PutObjectCommand(bucketParams));

    return `${S3_URL}/${location}`;
  } catch (error) {
    log_error(error);
    return null;
  }
}

async function uploadBufferToAzure(
  buffer: Buffer,
  type: string,
  location: string,
): Promise<string | null> {
  try {
    if (!azureContainerClient) {
      throw new Error("Azure Blob Storage not configured properly");
    }

    const blobClient = azureContainerClient.getBlockBlobClient(location);

    await blobClient.uploadData(buffer, {
      blobHTTPHeaders: {
        blobContentType: type,
      },
    });

    // Format URL with container name in the path
    const containerName = AZURE_STORAGE_CONTAINER || "worklenz";
    return `${AZURE_STORAGE_URL}/${containerName}/${location}`;
  } catch (error) {
    log_error(error);
    return null;
  }
}

async function uploadBufferToLocal(
  buffer: Buffer,
  type: string,
  location: string,
): Promise<string | null> {
  try {
    const storageDir = path.resolve(process.cwd(), "storage");
    const filePath = path.resolve(storageDir, location);

    // `location` is derived from client-supplied fields (file id/extension). Make
    // sure a crafted value with "../" segments cannot escape the storage dir and
    // turn this into an arbitrary filesystem write.
    const relative = path.relative(storageDir, filePath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      log_error(
        `Rejected local storage write outside storage dir: ${location} (type: ${type})`,
      );
      return null;
    }

    await fs.mkdir(path.dirname(filePath), { recursive: true });

    await fs.writeFile(filePath, buffer);

    return getPublicUrl(location);
  } catch (error) {
    log_error(error);
    return null;
  }
}

export async function uploadBuffer(
  buffer: Buffer,
  type: string,
  location: string,
): Promise<string | null> {
  if (STORAGE_PROVIDER === "local") {
    return uploadBufferToLocal(buffer, type, location);
  }

  if (STORAGE_PROVIDER === "azure") {
    return uploadBufferToAzure(buffer, type, location);
  }

  return uploadBufferToS3(buffer, type, location);
}
/**
 * Resolves a stored object key to a public URL, mirroring the URL shape
 * uploadBufferToS3/uploadBufferToAzure already produce at upload time. Lets
 * callers persist only the key and reconstruct the URL on read, so a
 * bucket/endpoint/provider change doesn't strand previously stored rows.
 */
export function getPublicUrl(key: string): string {
  if (STORAGE_PROVIDER === "local") {
    return `${STORAGE_LOCAL_URL}/storage/${key}`;
  }

  if (STORAGE_PROVIDER === "azure") {
    const containerName = AZURE_STORAGE_CONTAINER || "worklenz";
    return `${AZURE_STORAGE_URL}/${containerName}/${key}`;
  }

  return `${S3_URL}/${key}`;
}

export async function uploadBase64(base64Data: string, location: string) {
  try {
    const buffer = Buffer.from(
      base64Data.replace(/^data:(.*?);base64,/, ""),
      "base64",
    );
    const type = base64Data.split(";")[0].split(":")[1] || null;

    if (!type) return null;

    return await uploadBuffer(buffer, type, location);
  } catch (error) {
    log_error(error);
    return null;
  }
}

async function deleteObjectFromLocal(key: string) {
  try {
    const storageDir = path.resolve(process.cwd(), "storage");
    const filePath = path.resolve(storageDir, key);
    const relative = path.relative(storageDir, filePath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      log_error(`Rejected local storage delete outside storage dir: ${key}`);
      return null;
    }
    await fs.unlink(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return true;
    }
    log_error(error);
    return null;
  }
}

async function deleteObjectFromS3(key: string) {
  try {
    const input: DeleteObjectCommandInput = {
      Bucket: BUCKET,
      Key: key,
    };
    return await s3Client.send(new DeleteObjectCommand(input));
  } catch (error) {
    log_error(error);
    return null;
  }
}

async function deleteObjectFromAzure(key: string) {
  try {
    if (!azureContainerClient) {
      throw new Error("Azure Blob Storage not configured properly");
    }

    const blobClient = azureContainerClient.getBlockBlobClient(key);
    // A blob that is already gone counts as deleted, like on S3 and local storage.
    return await blobClient.deleteIfExists();
  } catch (error) {
    log_error(error);
    return null;
  }
}

export async function deleteObject(key: string) {
  if (STORAGE_PROVIDER === "local") {
    return deleteObjectFromLocal(key);
  }
  if (STORAGE_PROVIDER === "azure") {
    return deleteObjectFromAzure(key);
  }
  return deleteObjectFromS3(key);
}

async function copyObjectInS3(sourceKey: string, destinationKey: string) {
  try {
    const copyParams: CopyObjectCommandInput = {
      Bucket: BUCKET,
      // Sent as a header, which the SDK does not encode.
      CopySource: `${BUCKET}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`,
      Key: destinationKey,
    };
    await s3Client.send(new CopyObjectCommand(copyParams));
    return true;
  } catch (error) {
    log_error(error);
    return false;
  }
}

async function copyObjectInAzure(sourceKey: string, destinationKey: string) {
  try {
    if (!azureContainerClient) {
      throw new Error("Azure Blob Storage not configured properly");
    }

    const sourceBlobClient = azureContainerClient.getBlockBlobClient(sourceKey);
    const destinationBlobClient =
      azureContainerClient.getBlockBlobClient(destinationKey);

    // Azure Blob Storage copy operation - beginCopyFromURL returns a Promise that resolves to a poller
    const poller = await destinationBlobClient.beginCopyFromURL(
      sourceBlobClient.url,
    );

    // Wait for the copy operation to complete
    const { copyStatus } = await poller.pollUntilDone();
    if (copyStatus !== "success") throw new Error(`Copy to ${destinationKey} ended as ${copyStatus}`);

    return true;
  } catch (error) {
    log_error(error);
    return false;
  }
}

/** Copy an object within the configured storage provider, returning false on failure. */
export async function copyObject(sourceKey: string, destinationKey: string) {
  if (STORAGE_PROVIDER === "local") {
    try {
      const storageDir = path.resolve(process.cwd(), "storage");
      const source = path.resolve(storageDir, sourceKey);
      const destination = path.resolve(storageDir, destinationKey);
      if (!source.startsWith(`${storageDir}${path.sep}`) || !destination.startsWith(`${storageDir}${path.sep}`)) {
        throw new Error("Invalid storage key");
      }
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(source, destination);
      return true;
    } catch (error) {
      log_error(error);
      return false;
    }
  }
  if (STORAGE_PROVIDER === "azure") {
    return copyObjectInAzure(sourceKey, destinationKey);
  }
  return copyObjectInS3(sourceKey, destinationKey);
}

async function calculateStorageS3(prefix: string) {
  try {
    let totalSize = 0;
    let continuationToken;
    let response: any | null = null;

    do {
      const command: any = new ListObjectsV2Command({
        Bucket: BUCKET,
        Prefix: `${getRootDir()}/${prefix}`,
        ContinuationToken: continuationToken,
      });
      response = await s3Client.send(command);

      if (response?.Contents) {
        for (const obj of response.Contents) {
          totalSize += obj.Size;
        }
      }

      continuationToken = response.NextContinuationToken;
    } while (continuationToken);
    return totalSize;
  } catch (error) {
    log_error(error);
    return 0;
  }
}

async function calculateStorageAzure(prefix: string) {
  try {
    if (!azureContainerClient) {
      throw new Error("Azure Blob Storage not configured properly");
    }

    let totalSize = 0;
    const fullPrefix = `${getRootDir()}/${prefix}`;

    // List all blobs with the specified prefix
    for await (const blob of azureContainerClient.listBlobsFlat({
      prefix: fullPrefix,
    })) {
      if (blob.properties.contentLength) {
        totalSize += blob.properties.contentLength;
      }
    }

    return totalSize;
  } catch (error) {
    log_error(error);
    return 0;
  }
}

export async function calculateStorage(prefix: string) {
  if (STORAGE_PROVIDER === "azure") {
    return calculateStorageAzure(prefix);
  }
  return calculateStorageS3(prefix);
}

async function createPresignedUrlWithS3Client(key: string, file: string, expiresInSeconds = 3600, inline = false) {
  const fileExtension = path.extname(key).toLowerCase();
  const contentType = mimeTypes.lookup(fileExtension);
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: key,
    ResponseContentType: `${contentType}`,
    ResponseContentDisposition: `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file)}`,
  });
  return getSignedUrl(presignS3Client, command, { expiresIn: expiresInSeconds });
}

async function createPresignedUrlWithAzureClient(key: string, file: string, expiresInSeconds = 3600, inline = false) {
  try {
    if (
      !azureContainerClient ||
      !AZURE_STORAGE_ACCOUNT_NAME ||
      !AZURE_STORAGE_ACCOUNT_KEY
    ) {
      throw new Error("Azure Blob Storage not configured properly");
    }

    const blobClient = azureContainerClient.getBlockBlobClient(key);

    // Create a SAS token that's valid for one hour
    const sharedKeyCredential = new StorageSharedKeyCredential(
      AZURE_STORAGE_ACCOUNT_NAME,
      AZURE_STORAGE_ACCOUNT_KEY,
    );

    const fileExtension = path.extname(key).toLowerCase();
    const contentType = mimeTypes.lookup(fileExtension);
    const containerName = AZURE_STORAGE_CONTAINER || "worklenz";

    const sasOptions = {
      containerName,
      blobName: key,
      permissions: BlobSASPermissions.parse("r"), // Read permission
      startsOn: new Date(),
      expiresOn: new Date(new Date().valueOf() + expiresInSeconds * 1000),
      contentDisposition: `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file)}`,
      contentType: contentType || undefined,
    };

    const sasToken = generateBlobSASQueryParameters(
      sasOptions,
      sharedKeyCredential,
    ).toString();

    // Generate URL with container name in the path
    return `${AZURE_STORAGE_URL}/${containerName}/${key}?${sasToken}`;
  } catch (error) {
    log_error(error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Local provider: HMAC-signed, expiring download URLs served by /storage-dl
// ---------------------------------------------------------------------------

function localSignature(key: string, exp: number, inline: boolean, name: string): string {
  const secret = crypto.createHmac("sha256", getJwtSecret()).update("local-storage-download").digest();
  return crypto
    .createHmac("sha256", secret)
    .update(JSON.stringify([key, exp, inline ? 1 : 0, name]))
    .digest("hex");
}

function createLocalSignedUrl(key: string, file: string, expiresInSeconds: number, inline: boolean): string {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const query = new URLSearchParams({
    exp: String(exp),
    inline: inline ? "1" : "0",
    name: file || "",
    sig: localSignature(key, exp, inline, file || ""),
  });
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `${STORAGE_LOCAL_URL}/storage-dl/${encodedKey}?${query.toString()}`;
}

/**
 * Verifies a /storage-dl request and returns the absolute file path plus disposition,
 * or null when the signature is wrong, the link has expired, or the key escapes the storage dir.
 */
export function verifyLocalSignedUrl(
  key: string,
  query: { exp?: unknown; inline?: unknown; name?: unknown; sig?: unknown },
): { filePath: string; inline: boolean; name: string } | null {
  const exp = Number(query.exp);
  const inline = query.inline === "1";
  const name = typeof query.name === "string" ? query.name : "";
  const sig = typeof query.sig === "string" ? query.sig : "";
  if (!key || !Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return null;

  const expected = Buffer.from(localSignature(key, exp, inline, name));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;

  const storageDir = path.resolve(process.cwd(), "storage");
  const filePath = path.resolve(storageDir, key);
  if (!filePath.startsWith(`${storageDir}${path.sep}`)) return null;
  return { filePath, inline, name };
}

/**
 * A presigned download URL. `expiresInSeconds` defaults to one hour (the staff Files tab). Client
 * Portal downloads pass a much shorter value so a reused URL stops working soon after access is removed.
 */
export async function createPresignedUrlWithClient(key: string, file: string, expiresInSeconds = 3600, inline = false) {
  if (STORAGE_PROVIDER === "local") {
    return createLocalSignedUrl(key, file, expiresInSeconds, inline);
  }

  if (STORAGE_PROVIDER === "azure") {
    return createPresignedUrlWithAzureClient(key, file, expiresInSeconds, inline);
  }
  return createPresignedUrlWithS3Client(key, file, expiresInSeconds, inline);
}

// ---------------------------------------------------------------------------
// Presigned upload URL — browser uploads directly to storage (no Node proxy)
// ---------------------------------------------------------------------------

/**
 * Generate a presigned PUT URL for S3-compatible storage so the browser can upload directly.
 * Expires in 15 minutes — enough for large files on slow connections.
 * ContentType is intentionally NOT signed — S3 would reject the PUT if the
 * browser sends a slightly different Content-Type header (e.g. "application/pdf"
 * vs "application/pdf; charset=utf-8"), causing a silent 403 that looks like
 * a successful upload from the XHR perspective.
 */
async function createPresignedUploadUrlS3(
  key: string,
): Promise<string> {
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
  });
  return getSignedUrl(presignS3Client, command, { expiresIn: 900 }); // 15 min
}

/**
 * Generate a write-SAS URL for Azure Blob Storage so the browser can upload directly.
 * Expires in 15 minutes.
 */
async function createPresignedUploadUrlAzure(
  key: string,
): Promise<string | null> {
  try {
    if (
      !azureContainerClient ||
      !AZURE_STORAGE_ACCOUNT_NAME ||
      !AZURE_STORAGE_ACCOUNT_KEY
    ) {
      throw new Error("Azure Blob Storage not configured properly");
    }

    const sharedKeyCredential = new StorageSharedKeyCredential(
      AZURE_STORAGE_ACCOUNT_NAME,
      AZURE_STORAGE_ACCOUNT_KEY,
    );

    const containerName = AZURE_STORAGE_CONTAINER || "worklenz";
    const expiresOn = new Date(Date.now() + 15 * 60 * 1000); // 15 min

    const sasOptions = {
      containerName,
      blobName: key,
      permissions: BlobSASPermissions.parse("cw"), // create + write
      startsOn: new Date(),
      expiresOn,
    };

    const sasToken = generateBlobSASQueryParameters(
      sasOptions,
      sharedKeyCredential,
    ).toString();

    return `${AZURE_STORAGE_URL}/${containerName}/${key}?${sasToken}`;
  } catch (error) {
    log_error(error);
    return null;
  }
}

/**
 * Returns a presigned URL the browser can use to PUT a file directly to storage.
 * Works for both S3-compatible storage and Azure Blob Storage.
 */
export async function createPresignedUploadUrl(
  key: string,
): Promise<string | null> {
  try {
    if (STORAGE_PROVIDER === "azure") {
      return createPresignedUploadUrlAzure(key);
    }
    return createPresignedUploadUrlS3(key);
  } catch (error) {
    log_error(error);
    return null;
  }
}

/**
 * Where a direct upload of `key` lands first. An upload link works for 15 minutes and can be used again, so it
 * must not write to the file people open. Next to the final file, so the same bucket policy keeps it private.
 */
export const getPendingUploadKey = (key: string): string => `${key}.upload`;

/** Like `createPresignedUploadUrl`, for a file that `finishDirectUpload` moves to `key` when it is confirmed. */
export const createPendingUploadUrl = (key: string): Promise<string | null> =>
  createPresignedUploadUrl(getPendingUploadKey(key));

/**
 * Moves a confirmed upload to its final key and returns its real size, or null when nothing was uploaded. A
 * file that is already at the final key is never replaced: it was confirmed before, or its link was made by an
 * older version that uploaded there directly. An upload over `maxBytes` is removed and only its size returned.
 *
 * One confirmation of a file at a time, on all servers: a second one could otherwise copy what the link wrote
 * in the meantime over the file that was just confirmed.
 */
export async function finishDirectUpload(key: string, maxBytes: number): Promise<number | null> {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked;", [`direct-upload:${key}`]);
    // Not waited for: every waiting request would hold a database connection.
    if (!lock.rows[0]?.locked) throw new Error(`The upload to ${key} is already being confirmed`);
    return await moveUpload(key, maxBytes);
  } finally {
    // Nothing was written: this only releases the lock.
    await client.query("ROLLBACK").then(() => client.release(), (error: Error) => client.release(error));
  }
}

async function moveUpload(key: string, maxBytes: number): Promise<number | null> {
  const pendingKey = getPendingUploadKey(key);
  let size = await readObjectSize(key);
  if (size === null) {
    size = await readObjectSize(pendingKey);
    if (size === null) return null;
    if (size <= maxBytes) {
      // Throws instead of answering "nothing was uploaded", so the browser can confirm again.
      if (!(await copyObject(pendingKey, key))) throw new Error(`Could not move the uploaded file to ${key}`);
      // Read again: the link could have replaced the upload just before it was copied.
      size = await readObjectSize(key);
      if (size === null) throw new Error(`Could not read the uploaded file at ${key}`);
    }
  }
  if (size <= maxBytes) await deleteObject(pendingKey);
  // The record stays when this throws, so the cleanup job tries again.
  else if (!(await deleteUnconfirmedUpload(key))) throw new Error(`Could not delete the upload to ${key}`);
  return size;
}

/**
 * Removes an upload that was never confirmed, wherever its link wrote it. False when something is left. The
 * final file goes last, so it is still there when this fails: the record then stays, and a confirmation that
 * was already running may still activate it.
 */
export async function deleteUnconfirmedUpload(key: string): Promise<boolean> {
  return Boolean(await deleteObject(getPendingUploadKey(key))) && Boolean(await deleteObject(key));
}

/**
 * Verify that an object actually exists in storage after a direct upload.
 * Used by the confirm endpoint to prevent phantom DB records.
 */
export async function objectExists(key: string): Promise<boolean> {
  return (await getObjectSize(key)) !== null;
}

/**
 * Return the actual size (in bytes) of an object in storage, or null if it
 * doesn't exist. Used by the confirm endpoint to validate the real uploaded
 * size against the client-reported size from presign — the browser PUTs
 * directly to storage, so this is the only trustworthy size check.
 */
export async function getObjectSize(key: string): Promise<number | null> {
  try {
    return await readObjectSize(key);
  } catch {
    return null;
  }
}

/** Like `getObjectSize`, but throws when the storage did not answer, so that a file is not taken for missing. */
async function readObjectSize(key: string): Promise<number | null> {
  try {
    if (STORAGE_PROVIDER === "local") {
      const storageDir = path.resolve(process.cwd(), "storage");
      const filePath = path.resolve(storageDir, key);
      const relative = path.relative(storageDir, filePath);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
        return null;
      }
      const stat = await fs.stat(filePath);
      return stat.size;
    }

    if (STORAGE_PROVIDER === "azure") {
      if (!azureContainerClient) return null;
      const blobClient = azureContainerClient.getBlockBlobClient(key);
      const props = await blobClient.getProperties();
      // While a copy runs, and after it failed, Azure shows an empty blob in its place.
      if (props.copyStatus && props.copyStatus !== "success") return null;
      return props.contentLength ?? null;
    }

    // S3-compatible storage — HeadObject throws if the key doesn't exist
    const head = await s3Client.send(
      new HeadObjectCommand({ Bucket: BUCKET, Key: key }),
    );
    return head.ContentLength ?? null;
  } catch (error) {
    const { code, statusCode, $metadata } = error as {
      code?: string;
      statusCode?: number;
      $metadata?: { httpStatusCode?: number };
    };
    const status = statusCode ?? $metadata?.httpStatusCode;
    // S3 answers 403 for a missing file when the app may not list the bucket.
    if (code === "ENOENT" || code === "ENOTDIR" || status === 404 || status === 403) return null;
    throw error;
  }
}

/**
 * Downloads an object as a Buffer (used by task-export ZIP bundling).
 * Returns null if the object is missing or cannot be read.
 */
export async function getObjectBuffer(key: string): Promise<Buffer | null> {
  try {
    if (STORAGE_PROVIDER === "local") {
      const storageDir = path.resolve(process.cwd(), "storage");
      const filePath = path.resolve(storageDir, key);
      const relative = path.relative(storageDir, filePath);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
        log_error(`Rejected local storage read outside storage dir: ${key}`);
        return null;
      }
      return await fs.readFile(filePath);
    }

    if (STORAGE_PROVIDER === "azure") {
      if (!azureContainerClient) return null;
      const blobClient = azureContainerClient.getBlockBlobClient(key);
      return await blobClient.downloadToBuffer();
    }

    const response = await s3Client.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: key }),
    );
    const body = response.Body;
    if (!body) return null;

    // AWS SDK v3 Body is AsyncIterable / Readable
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  } catch (error) {
    log_error(error);
    return null;
  }
}
