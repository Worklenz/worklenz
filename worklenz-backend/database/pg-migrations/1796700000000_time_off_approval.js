'use strict';

/**
 * Time-off approval, step 1/2: lifecycle columns + audit table.
 *
 * - member_time_off gets status / requested_by / decided_by / decided_at / decision_note.
 *   Every existing row already takes effect today, so all of them are backfilled as 'approved'.
 * - `status` keeps DEFAULT 'approved' on purpose: during a rolling deploy, instances still
 *   running the old code insert without a status and must behave exactly as before.
 *   It is deliberately never dropped: that would break old inserts the moment this runs, and the
 *   default alone does not make old readers ignore pending/cancelled leave, so do not serve an old
 *   backend once the new lifecycle writes those rows.
 * - time_off_task_resolutions records what was done to each affected task on approval. Cover and
 *   Redistribute rows are overrides (see day_allocations); Reassign/Unassign are permanent.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
ALTER TABLE member_time_off
    ADD COLUMN IF NOT EXISTS status        VARCHAR(20),
    ADD COLUMN IF NOT EXISTS requested_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS decided_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS decided_at    TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS decision_note TEXT;

UPDATE member_time_off
   SET status       = 'approved',
       requested_by = COALESCE(requested_by, created_by),
       decided_by   = COALESCE(decided_by, created_by),
       decided_at   = COALESCE(decided_at, created_at)
 WHERE status IS NULL;

ALTER TABLE member_time_off
    ALTER COLUMN status SET DEFAULT 'approved',
    ALTER COLUMN status SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'member_time_off_status_check'
    ) THEN
        ALTER TABLE member_time_off
            ADD CONSTRAINT member_time_off_status_check
            CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_member_time_off_org_status_start
    ON member_time_off (organization_id, status, start_date);

-- Capacity function and reporting filter by member + status + dates.
CREATE INDEX IF NOT EXISTS idx_member_time_off_member_status_dates
    ON member_time_off (team_member_id, status, start_date, end_date);

CREATE TABLE IF NOT EXISTS time_off_task_resolutions (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- RESTRICT keeps the audit trail: a leave with resolutions is cancelled, not deleted.
    time_off_id     UUID NOT NULL REFERENCES member_time_off(id) ON DELETE RESTRICT,
    task_id         UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    action          VARCHAR(30) NOT NULL
                    CHECK (action IN ('cover_by_coassignee', 'redistribute', 'reassign', 'unassign', 'keep')),
    from_member_id  UUID NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
    to_member_id    UUID REFERENCES team_members(id) ON DELETE SET NULL,
    -- 'leave_days': the new member of a partial-overlap reassign holds hours only on the leave days.
    -- 'full': a normal assignee.
    to_member_scope VARCHAR(12) NOT NULL DEFAULT 'full'
                    CHECK (to_member_scope IN ('leave_days', 'full')),
    hours_moved     NUMERIC(8, 2) NOT NULL DEFAULT 0,
    -- Per-day moves that make cover/redistribute persist:
    -- [{ "date": "2026-12-21", "from_hours": 4, "to": [{ "member_id": "..", "hours": 2 }],
    --    "spread": [{ "date": "2026-12-22", "hours": 1 }] }]
    day_allocations JSONB NOT NULL DEFAULT '[]'::JSONB,
    -- false once an edit moves the leave away from these days (audit rows are kept).
    active          BOOLEAN NOT NULL DEFAULT TRUE,
    decided_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_time_off_task_resolutions_time_off ON time_off_task_resolutions (time_off_id);
CREATE INDEX IF NOT EXISTS idx_time_off_task_resolutions_task ON time_off_task_resolutions (task_id);
-- One live resolution per (leave, task); re-resolving replaces it in the same transaction.
CREATE UNIQUE INDEX IF NOT EXISTS uq_time_off_task_resolutions_time_off_task
    ON time_off_task_resolutions (time_off_id, task_id);
`);
};

exports.down = (pgm) => {
  pgm.sql(`
DROP TABLE IF EXISTS time_off_task_resolutions;
DROP INDEX IF EXISTS idx_member_time_off_member_status_dates;
DROP INDEX IF EXISTS idx_member_time_off_org_status_start;
ALTER TABLE member_time_off DROP CONSTRAINT IF EXISTS member_time_off_status_check;
ALTER TABLE member_time_off
    DROP COLUMN IF EXISTS decision_note,
    DROP COLUMN IF EXISTS decided_at,
    DROP COLUMN IF EXISTS decided_by,
    DROP COLUMN IF EXISTS requested_by,
    DROP COLUMN IF EXISTS status;
`);
};
