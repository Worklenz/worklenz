import { PoolClient } from "pg";

/** Autosaves by one person within this window share a version. */
const VERSION_WINDOW = "10 minutes";

/**
 * Keeps the state a page had before its first recorded edit, so pages written before
 * history existed can still be restored. Call before updating the page.
 */
export const keepOriginalVersion = async (client: PoolClient, documentId: string): Promise<void> => {
  await client.query(
    `INSERT INTO project_document_versions
       (document_id, title, content, edited_by, is_public_edit, is_sealed, created_at, updated_at)
     SELECT d.id, d.title, d.content, d.updated_by,
            d.updated_by IS NULL AND d.public_edited_at IS NOT DISTINCT FROM d.updated_at,
            TRUE, d.updated_at, d.updated_at
     FROM project_documents d
     WHERE d.id = $1
       AND NOT EXISTS (SELECT 1 FROM project_document_versions v WHERE v.document_id = d.id)`,
    [documentId]
  );
};

/** Snapshots the page as it now stands. Call after updating it, in the same transaction. */
export const recordVersion = async (
  client: PoolClient,
  documentId: string,
  options: { isPublicEdit?: boolean; restoredFrom?: Date | string } = {}
): Promise<void> => {
  const isPublicEdit = !!options.isPublicEdit;
  const restoredFrom = options.restoredFrom ?? null;

  if (!restoredFrom) {
    const merged = await client.query(
      `UPDATE project_document_versions v
       SET title = d.title, content = d.content, updated_at = d.updated_at
       FROM project_documents d
       WHERE d.id = $1
         AND v.id = (
           SELECT id FROM project_document_versions
           WHERE document_id = $1
           ORDER BY updated_at DESC, created_at DESC
           LIMIT 1
         )
         AND NOT v.is_sealed
         AND v.edited_by IS NOT DISTINCT FROM d.updated_by
         AND v.is_public_edit = $2
         AND v.created_at > d.updated_at - $3::interval`,
      [documentId, isPublicEdit, VERSION_WINDOW]
    );
    if (merged.rowCount) return;
  }

  await client.query(
    `INSERT INTO project_document_versions
       (document_id, title, content, edited_by, is_public_edit, is_sealed, restored_from, created_at, updated_at)
     SELECT id, title, content, updated_by, $2, $3::timestamptz IS NOT NULL, $3, updated_at, updated_at
     FROM project_documents
     WHERE id = $1`,
    [documentId, isPublicEdit, restoredFrom]
  );
};
