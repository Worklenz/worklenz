/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS project_roadmap_group_dates (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      group_type TEXT NOT NULL CHECK (group_type IN ('status', 'priority')),
      group_id TEXT NOT NULL,
      start_date DATE,
      end_date DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT project_roadmap_group_dates_valid_range
        CHECK (start_date IS NULL OR end_date IS NULL OR start_date <= end_date),
      CONSTRAINT project_roadmap_group_dates_unique_group
        UNIQUE (project_id, group_type, group_id)
    );
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS project_roadmap_group_dates;`);
};
