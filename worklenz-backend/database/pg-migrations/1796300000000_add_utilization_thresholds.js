'use strict';

/**
 * Work-policy thresholds the reports use to label a member under, optimal or over,
 * and an updated_at that records when a time log row was written, including edits
 * and imports of past work, so reports can say that a past period changed.
 */
exports.up = (pgm) => pgm.sql(`
  ALTER TABLE organizations
    ADD COLUMN IF NOT EXISTS utilization_optimal_min_threshold_percent NUMERIC NOT NULL DEFAULT 90,
    ADD COLUMN IF NOT EXISTS utilization_optimal_max_threshold_percent NUMERIC NOT NULL DEFAULT 110;

  CREATE OR REPLACE FUNCTION set_task_work_log_updated_at() RETURNS TRIGGER AS $$
  BEGIN
    -- The wall clock, not the transaction start: a long transaction's rows must
    -- not look older than a report that could not yet see them.
    NEW.updated_at = clock_timestamp();
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;

  CREATE OR REPLACE TRIGGER set_task_work_log_updated_at
    BEFORE INSERT OR UPDATE ON task_work_log
    FOR EACH ROW
    EXECUTE FUNCTION set_task_work_log_updated_at();
`);

exports.down = () => {
  // Rolled back manually: the columns hold organization settings.
};
