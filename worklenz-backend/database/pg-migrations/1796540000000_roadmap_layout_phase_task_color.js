'use strict';
// The Roadmap "Layout options" panel offers 'phase' as a task colour, but the CHECKs added in
// 1796530000000 only allowed default / status / priority / none, so saving a Phase layout failed.

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE project_roadmap_layouts
      DROP CONSTRAINT IF EXISTS project_roadmap_layouts_task_color_check,
      DROP CONSTRAINT IF EXISTS project_roadmap_layouts_previous_task_color_check;

    ALTER TABLE project_roadmap_layouts
      ADD CONSTRAINT project_roadmap_layouts_task_color_check
        CHECK (task_color IN ('default', 'phase', 'status', 'priority', 'none')),
      ADD CONSTRAINT project_roadmap_layouts_previous_task_color_check
        CHECK (previous_task_color IN ('default', 'phase', 'status', 'priority', 'none'));
  `);
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
exports.down = (pgm) => {
  pgm.sql(`
    UPDATE project_roadmap_layouts SET task_color = 'default' WHERE task_color = 'phase';
    UPDATE project_roadmap_layouts SET previous_task_color = NULL WHERE previous_task_color = 'phase';

    ALTER TABLE project_roadmap_layouts
      DROP CONSTRAINT IF EXISTS project_roadmap_layouts_task_color_check,
      DROP CONSTRAINT IF EXISTS project_roadmap_layouts_previous_task_color_check;

    ALTER TABLE project_roadmap_layouts
      ADD CONSTRAINT project_roadmap_layouts_task_color_check
        CHECK (task_color IN ('default', 'status', 'priority', 'none')),
      ADD CONSTRAINT project_roadmap_layouts_previous_task_color_check
        CHECK (previous_task_color IN ('default', 'status', 'priority', 'none'));
  `);
};
