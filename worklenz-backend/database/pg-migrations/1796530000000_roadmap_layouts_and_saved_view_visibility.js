'use strict';
// Roadmap layouts and Roadmap tabs (#2610).
//  - project_roadmap_layouts: the built-in Roadmap tab's saved layout, one row per project,
//    created on first save. previous_task_color backs "Undo last save".
//  - project_saved_views: gains 'roadmap' as a base view, a shared/personal visibility, and
//    previous_config for one-step undo. Existing rows become 'shared', as they behave today.
// The API validates the config documents (src/shared/project-saved-views.ts); the CHECKs below
// are only a last line of defence.

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS project_roadmap_layouts (
      project_id          UUID                                               NOT NULL,
      task_color          TEXT                     DEFAULT 'default'         NOT NULL
                               CHECK (task_color IN ('default', 'status', 'priority', 'none')),
      previous_task_color TEXT
                               CHECK (previous_task_color IN ('default', 'status', 'priority', 'none')),
      updated_by          UUID,
      updated_at          TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
    );

    ALTER TABLE project_roadmap_layouts
      ADD CONSTRAINT project_roadmap_layouts_pk PRIMARY KEY (project_id);

    ALTER TABLE project_roadmap_layouts
      ADD CONSTRAINT project_roadmap_layouts_project_id_fk
        FOREIGN KEY (project_id) REFERENCES projects
          ON DELETE CASCADE;

    ALTER TABLE project_roadmap_layouts
      ADD CONSTRAINT project_roadmap_layouts_updated_by_fk
        FOREIGN KEY (updated_by) REFERENCES users
          ON DELETE SET NULL;

    ALTER TABLE project_saved_views
      ADD COLUMN IF NOT EXISTS visibility TEXT DEFAULT 'shared' NOT NULL,
      ADD COLUMN IF NOT EXISTS previous_config JSONB;

    ALTER TABLE project_saved_views
      ADD CONSTRAINT project_saved_views_visibility_check
        CHECK (visibility IN ('shared', 'personal'));

    ALTER TABLE project_saved_views
      ADD CONSTRAINT project_saved_views_previous_config_check
        CHECK (previous_config IS NULL OR jsonb_typeof(previous_config) = 'object');

    ALTER TABLE project_saved_views DROP CONSTRAINT IF EXISTS project_saved_views_base_view_check;
    ALTER TABLE project_saved_views
      ADD CONSTRAINT project_saved_views_base_view_check
        CHECK (base_view IN ('tasks-list', 'roadmap'));
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`
    -- Roadmap tabs cannot exist once 'roadmap' is no longer an allowed base view.
    DELETE FROM project_saved_views WHERE base_view = 'roadmap';

    ALTER TABLE project_saved_views DROP CONSTRAINT IF EXISTS project_saved_views_base_view_check;
    ALTER TABLE project_saved_views
      ADD CONSTRAINT project_saved_views_base_view_check
        CHECK (base_view IN ('tasks-list'));

    ALTER TABLE project_saved_views
      DROP CONSTRAINT IF EXISTS project_saved_views_previous_config_check,
      DROP CONSTRAINT IF EXISTS project_saved_views_visibility_check;

    ALTER TABLE project_saved_views
      DROP COLUMN IF EXISTS previous_config,
      DROP COLUMN IF EXISTS visibility;

    DROP TABLE IF EXISTS project_roadmap_layouts;
  `);
};
