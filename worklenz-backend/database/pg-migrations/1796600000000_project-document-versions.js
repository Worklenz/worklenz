/**
 * Snapshots of a page's title and content, so earlier states can be read and restored.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.up = async (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS project_document_versions (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      document_id UUID NOT NULL REFERENCES project_documents(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      content JSONB NOT NULL,
      edited_by UUID REFERENCES users(id) ON DELETE SET NULL,
      is_public_edit BOOLEAN NOT NULL DEFAULT FALSE,
      -- A sealed version is never overwritten by later autosaves.
      is_sealed BOOLEAN NOT NULL DEFAULT FALSE,
      restored_from TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS project_document_versions_document_idx
      ON project_document_versions (document_id, updated_at DESC);
  `);
};

/**
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.down = async (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS project_document_versions;`);
};
