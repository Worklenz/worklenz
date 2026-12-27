'use strict';

/**
 * Template-level labels for custom project templates.
 *
 * Until now a custom template's labels were derived only from its task labels
 * (cpt_task_labels). Labels added in the "Edit Project Template" editor are not
 * attached to any task, so they were dropped on save and never shown in the
 * template preview (issue #1267). This table links a template to team labels
 * directly, independently of tasks.
 */

/** @type {import('node-pg-migrate').ColumnDefinitions | undefined} */
exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = async (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS cpt_labels (
      id          UUID                     DEFAULT uuid_generate_v4() NOT NULL,
      template_id UUID                                                NOT NULL,
      label_id    UUID                                                NOT NULL,
      sort_order  INTEGER                  DEFAULT 0                  NOT NULL,
      created_at  TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP  NOT NULL,
      CONSTRAINT cpt_labels_pk PRIMARY KEY (id),
      CONSTRAINT cpt_labels_template_id_fk
        FOREIGN KEY (template_id) REFERENCES custom_project_templates (id) ON DELETE CASCADE,
      CONSTRAINT cpt_labels_label_id_fk
        FOREIGN KEY (label_id) REFERENCES team_labels (id) ON DELETE CASCADE,
      CONSTRAINT cpt_labels_template_label_unique
        UNIQUE (template_id, label_id)
    );

    COMMENT ON TABLE cpt_labels IS
      'Labels saved on a custom project template, independent of template tasks.';

    CREATE INDEX IF NOT EXISTS idx_cpt_labels_label_id
      ON cpt_labels (label_id);

    -- The API connects as worklenz_client, whose table grants
    -- (database/sql/5_database_user.sql) only cover tables that existed when
    -- they ran. Grant on the new table when that role exists.
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'worklenz_client') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE cpt_labels TO worklenz_client;
      END IF;
    END
    $$;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = async (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS cpt_labels;`);
};
