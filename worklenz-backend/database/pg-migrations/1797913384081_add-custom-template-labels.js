
/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE cpt_template_labels (
      template_id UUID NOT NULL
        REFERENCES custom_project_templates(id) ON DELETE CASCADE,
      label_id UUID NOT NULL
        REFERENCES team_labels(id) ON DELETE CASCADE,
      PRIMARY KEY (template_id, label_id)
    );

    CREATE INDEX idx_cpt_template_labels_label_id
      ON cpt_template_labels(label_id);

    -- Preserve labels already used by tasks in existing templates.
    INSERT INTO cpt_template_labels (template_id, label_id)
    SELECT DISTINCT
      ct.template_id,
      ctl.label_id
    FROM cpt_tasks ct
    JOIN cpt_task_labels ctl
      ON ctl.task_id = ct.id
    JOIN team_labels tl
      ON tl.id = ctl.label_id
     AND tl.team_id = (
       SELECT cpt.team_id
       FROM custom_project_templates cpt
       WHERE cpt.id = ct.template_id
     )
    WHERE ct.template_id IS NOT NULL
    ON CONFLICT (template_id, label_id) DO NOTHING;
  `);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS cpt_template_labels;
  `);
};
