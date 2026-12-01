/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
    ALTER TABLE project_documents
      ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES teams(id) ON DELETE CASCADE;

    UPDATE project_documents d
    SET team_id = p.team_id
    FROM projects p
    WHERE d.project_id = p.id
      AND d.team_id IS NULL;

    ALTER TABLE project_documents
      ALTER COLUMN team_id SET NOT NULL;

    ALTER TABLE project_documents
      ALTER COLUMN project_id DROP NOT NULL;

    ALTER TABLE project_documents
      ADD COLUMN IF NOT EXISTS public_share_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS public_share_token TEXT,
      ADD COLUMN IF NOT EXISTS public_share_permission TEXT NOT NULL DEFAULT 'view',
      ADD COLUMN IF NOT EXISTS public_share_expires_at TIMESTAMP WITH TIME ZONE;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'project_documents_public_share_permission_check'
      ) THEN
        ALTER TABLE project_documents
          ADD CONSTRAINT project_documents_public_share_permission_check
          CHECK (public_share_permission IN ('view', 'edit'));
      END IF;
    END $$;

    CREATE INDEX IF NOT EXISTS idx_project_documents_team
      ON project_documents (team_id, parent_id, position)
      WHERE deleted_at IS NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_documents_share_token
      ON project_documents (public_share_token)
      WHERE public_share_token IS NOT NULL AND deleted_at IS NULL;
  `);
};

exports.down = async (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS idx_project_documents_share_token;
    DROP INDEX IF EXISTS idx_project_documents_team;

    ALTER TABLE project_documents
      DROP CONSTRAINT IF EXISTS project_documents_public_share_permission_check;

    ALTER TABLE project_documents
      DROP COLUMN IF EXISTS public_share_expires_at,
      DROP COLUMN IF EXISTS public_share_permission,
      DROP COLUMN IF EXISTS public_share_token,
      DROP COLUMN IF EXISTS public_share_enabled;

    DELETE FROM project_documents WHERE project_id IS NULL;

    ALTER TABLE project_documents
      ALTER COLUMN project_id SET NOT NULL;

    ALTER TABLE project_documents
      DROP COLUMN IF EXISTS team_id;
  `);
};
