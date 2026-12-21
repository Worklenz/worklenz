/**
 * Documents belong to a team and optionally to a project, and can be shared by public link.
 *
 * Statements are idempotent: an earlier draft of this migration was committed on another
 * branch and may already have run on some databases.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.up = async (pgm) => {
  pgm.sql(`
    ALTER TABLE project_documents
      ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES teams(id) ON DELETE CASCADE;

    UPDATE project_documents d
    SET team_id = p.team_id
    FROM projects p
    WHERE d.project_id = p.id
      AND d.team_id IS NULL;

    -- A page inside a project always belongs to that project's team. This also keeps
    -- application instances that do not send team_id working during a rolling deploy.
    CREATE OR REPLACE FUNCTION set_project_document_team() RETURNS trigger AS $fn$
    BEGIN
      IF NEW.project_id IS NOT NULL THEN
        SELECT team_id INTO NEW.team_id FROM projects WHERE id = NEW.project_id;
      END IF;
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS project_documents_set_team ON project_documents;
    CREATE TRIGGER project_documents_set_team
      BEFORE INSERT OR UPDATE OF project_id, team_id ON project_documents
      FOR EACH ROW EXECUTE FUNCTION set_project_document_team();

    ALTER TABLE project_documents
      ALTER COLUMN team_id SET NOT NULL;

    ALTER TABLE project_documents
      ALTER COLUMN project_id DROP NOT NULL;

    ALTER TABLE project_documents
      ADD COLUMN IF NOT EXISTS public_share_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS public_share_token TEXT,
      ADD COLUMN IF NOT EXISTS public_share_permission TEXT NOT NULL DEFAULT 'view',
      ADD COLUMN IF NOT EXISTS public_share_expires_at TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS public_edited_at TIMESTAMP WITH TIME ZONE;

    ALTER TABLE project_documents
      DROP CONSTRAINT IF EXISTS project_documents_public_share_permission_check;
    ALTER TABLE project_documents
      ADD CONSTRAINT project_documents_public_share_permission_check
      CHECK (public_share_permission IN ('view', 'edit'));

    CREATE INDEX IF NOT EXISTS idx_project_documents_team
      ON project_documents (team_id, parent_id, position)
      WHERE deleted_at IS NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_documents_share_token
      ON project_documents (public_share_token)
      WHERE public_share_token IS NOT NULL;
  `);
};

exports.down = async (pgm) => {
  pgm.sql(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM project_documents WHERE project_id IS NULL) THEN
        RAISE EXCEPTION 'Cannot roll back: documents without a project exist. Export them, then connect each one to a project or delete it, and run the rollback again.';
      END IF;
    END $$;

    DROP TRIGGER IF EXISTS project_documents_set_team ON project_documents;
    DROP FUNCTION IF EXISTS set_project_document_team();

    DROP INDEX IF EXISTS idx_project_documents_share_token;
    DROP INDEX IF EXISTS idx_project_documents_team;

    ALTER TABLE project_documents
      DROP CONSTRAINT IF EXISTS project_documents_public_share_permission_check;

    ALTER TABLE project_documents
      DROP COLUMN IF EXISTS public_edited_at,
      DROP COLUMN IF EXISTS public_share_expires_at,
      DROP COLUMN IF EXISTS public_share_permission,
      DROP COLUMN IF EXISTS public_share_token,
      DROP COLUMN IF EXISTS public_share_enabled;

    ALTER TABLE project_documents
      ALTER COLUMN project_id SET NOT NULL;

    ALTER TABLE project_documents
      DROP COLUMN IF EXISTS team_id;
  `);
};
