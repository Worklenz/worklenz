'use strict';

/**
 * Timesheet approvals, step S1: schema.
 *
 * - One timesheet per person per organization per week: UNIQUE (user_id, organization_id, week_start).
 * - Nothing is backfilled and no settings rows are created. A timesheet_settings row appears when an
 *   org first enables the feature; timesheets rows are created lazily by the week service (S2).
 * - Deadline offsets are minutes after period_end (the exclusive end instant of the week, in the
 *   member's timezone). Defaults: submit -1 (Friday 23:59 for a Saturday to Friday week) and
 *   approve 4319 (Monday 23:59).
 * - weekly_hours NULL means organizations.hours_per_day x working days. Same for
 *   timesheet_member_settings.weekly_hours_override.
 * - Reminder dedupe: automatic reminders are guarded by timesheet_reminder_log's unique key.
 *   Manual reminders are limited by timesheets.last_reminded_at (service) and write a 'reminded' event.
 * - FKs: user_id and organization_id cascade; actor columns SET NULL so history survives.
 * - New notification_settings flags default to TRUE, so existing users keep receiving everything.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm
 */
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.sql(`
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE t.typname = 'timesheet_status' AND n.nspname = current_schema()
    ) THEN
        CREATE TYPE timesheet_status AS ENUM ('open', 'submitted', 'approved', 'rejected');
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS timesheet_settings (
    organization_id             UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    enabled                     BOOLEAN       NOT NULL DEFAULT FALSE,
    approvals_enabled_at        TIMESTAMPTZ,
    week_start_day              SMALLINT      NOT NULL DEFAULT 1 CHECK (week_start_day BETWEEN 0 AND 6),
    weekly_hours                NUMERIC(5, 2) CHECK (weekly_hours IS NULL OR weekly_hours > 0),
    count_time_off              BOOLEAN       NOT NULL DEFAULT TRUE,
    strict_submit               BOOLEAN       NOT NULL DEFAULT FALSE,
    submit_deadline_offset_min  INTEGER       NOT NULL DEFAULT -1,
    approval_deadline_offset_min INTEGER      NOT NULL DEFAULT 4319,
    back_weeks                  SMALLINT      NOT NULL DEFAULT 3 CHECK (back_weeks BETWEEN 0 AND 12),
    forward_weeks               SMALLINT      NOT NULL DEFAULT 3 CHECK (forward_weeks BETWEEN 0 AND 12),
    max_optional_approvers      SMALLINT      NOT NULL DEFAULT 3 CHECK (max_optional_approvers BETWEEN 0 AND 10),
    fallback_approver           BOOLEAN       NOT NULL DEFAULT TRUE,
    lock_approved               BOOLEAN       NOT NULL DEFAULT TRUE,
    reports_approved_only       BOOLEAN       NOT NULL DEFAULT FALSE,
    email_enabled               BOOLEAN       NOT NULL DEFAULT TRUE,
    auto_remind_members         BOOLEAN       NOT NULL DEFAULT TRUE,
    auto_remind_approvers       BOOLEAN       NOT NULL DEFAULT TRUE,
    scope                       JSONB         NOT NULL DEFAULT '{}'::JSONB,
    created_at                  TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                  TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS timesheet_member_settings (
    organization_id        UUID          NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id                UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    weekly_hours_override  NUMERIC(5, 2) CHECK (weekly_hours_override IS NULL OR weekly_hours_override > 0),
    exempt                 BOOLEAN       NOT NULL DEFAULT FALSE,
    created_at             TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at             TIMESTAMPTZ   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, user_id)
);

-- Optional approvers only. Mandatory ones are read live from team_members.reports_to_member_id.
-- The per-person maximum is enforced in the service (timesheet_settings.max_optional_approvers).
CREATE TABLE IF NOT EXISTS timesheet_optional_approvers (
    id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id  UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id          UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    approver_user_id UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_by         UUID        REFERENCES users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT timesheet_optional_approvers_unique UNIQUE (organization_id, user_id, approver_user_id),
    CONSTRAINT timesheet_optional_approvers_not_self CHECK (user_id <> approver_user_id)
);

CREATE INDEX IF NOT EXISTS idx_timesheet_optional_approvers_approver
    ON timesheet_optional_approvers (organization_id, approver_user_id);

CREATE TABLE IF NOT EXISTS timesheets (
    id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id          UUID             NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id  UUID             NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    week_start       DATE             NOT NULL,
    -- The IANA zone used to compute period_start / period_end. Stored so a later timezone change
    -- does not rewrite the week.
    timezone         TEXT             NOT NULL,
    period_start     TIMESTAMPTZ      NOT NULL,
    period_end       TIMESTAMPTZ      NOT NULL,
    status           timesheet_status NOT NULL DEFAULT 'open',
    required_seconds INTEGER,
    reported_seconds INTEGER,
    submitted_at     TIMESTAMPTZ,
    submitted_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    submit_note      TEXT,
    decided_at       TIMESTAMPTZ,
    decided_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    rejection_reason TEXT,
    last_reminded_at TIMESTAMPTZ,
    version          INTEGER          NOT NULL DEFAULT 1,
    created_at       TIMESTAMPTZ      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMPTZ      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT timesheets_user_org_week_unique UNIQUE (user_id, organization_id, week_start),
    CONSTRAINT timesheets_period_check CHECK (period_end > period_start)
);

CREATE INDEX IF NOT EXISTS idx_timesheets_org_week_status
    ON timesheets (organization_id, week_start, status);

-- Approved-time filter for reports (S12): logs of a user inside an approved period.
CREATE INDEX IF NOT EXISTS idx_timesheets_approved_period
    ON timesheets (user_id, period_start, period_end)
    WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS timesheet_events (
    id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    timesheet_id UUID        NOT NULL REFERENCES timesheets(id) ON DELETE CASCADE,
    action       TEXT        NOT NULL CHECK (action IN (
                     'submitted', 'recalled', 'approved', 'rejected', 'reopened', 'reminded',
                     'auto_approved', 'approver_added', 'approver_removed', 'logs_deleted')),
    actor_id     UUID        REFERENCES users(id) ON DELETE SET NULL,
    comment      TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_timesheet_events_timesheet
    ON timesheet_events (timesheet_id, created_at);

-- Automatic reminders only (S11). The unique key stops a restart or a second instance sending twice.
CREATE TABLE IF NOT EXISTS timesheet_reminder_log (
    id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id    UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    kind              TEXT        NOT NULL CHECK (kind IN ('member_submission', 'approver_digest')),
    recipient_user_id UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    week_start        DATE        NOT NULL,
    sent_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT timesheet_reminder_log_unique UNIQUE (kind, recipient_user_id, week_start)
);

CREATE INDEX IF NOT EXISTS idx_timesheet_reminder_log_org
    ON timesheet_reminder_log (organization_id, week_start);

-- DEFAULT TRUE keeps every existing user receiving these emails. Rejection emails ignore the flags.
-- The rule for people in several teams (one row per user and team) is settled in S10.
ALTER TABLE notification_settings
    ADD COLUMN IF NOT EXISTS timesheet_approval_emails BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS timesheet_reminder_emails BOOLEAN NOT NULL DEFAULT TRUE;
`);
};

exports.down = (pgm) => {
  pgm.sql(`
ALTER TABLE notification_settings
    DROP COLUMN IF EXISTS timesheet_approval_emails,
    DROP COLUMN IF EXISTS timesheet_reminder_emails;

DROP TABLE IF EXISTS timesheet_reminder_log;
DROP TABLE IF EXISTS timesheet_events;
DROP TABLE IF EXISTS timesheets;
DROP TABLE IF EXISTS timesheet_optional_approvers;
DROP TABLE IF EXISTS timesheet_member_settings;
DROP TABLE IF EXISTS timesheet_settings;
DROP TYPE IF EXISTS timesheet_status;
`);
};
