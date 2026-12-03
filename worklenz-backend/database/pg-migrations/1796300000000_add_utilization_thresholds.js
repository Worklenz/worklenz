'use strict';

/**
 * Work-policy thresholds the reports use to label a member under, optimal or over,
 * and an updated_at that moves when a time log is edited, so reports can say that
 * a past period changed.
 */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE organizations
    ADD COLUMN IF NOT EXISTS utilization_optimal_min_threshold_percent NUMERIC NOT NULL DEFAULT 90,
    ADD COLUMN IF NOT EXISTS utilization_optimal_max_threshold_percent NUMERIC NOT NULL DEFAULT 110;

  CREATE OR REPLACE FUNCTION set_task_work_log_updated_at() RETURNS TRIGGER AS $$
  BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;

  CREATE OR REPLACE TRIGGER set_task_work_log_updated_at
    BEFORE UPDATE ON task_work_log
    FOR EACH ROW
    EXECUTE FUNCTION set_task_work_log_updated_at();
`);

exports.down = () => {
  // Rolled back manually: the columns hold organization settings.
};
