import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { getSubmitBlock, SUBMIT_BLOCK_MESSAGES } from "../../shared/timesheet-submit-rules";
import { TimesheetStatus } from "../../shared/timesheet-week.types";
import { hasOtherApprover } from "./approvers.service";
import { getNoTimesheetReason } from "./capabilities.service";
import { notifyTimesheetEvent } from "./notify-hook";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { getTimesheetSettings } from "./timesheet-settings.service";
import { resolveRequestedWeek } from "./my-week.service";
import { getUserWeekHours } from "./week.service";
import { hasRunningTimerInWeek } from "./write-guard.service";

export interface SubmitInput {
  note?: string | null;
  /** Optional now; the approver actions of S6 make it required. A mismatch answers 409 STALE_VERSION. */
  version?: number;
}

export interface TimesheetTransition {
  weekStart: string;
  status: TimesheetStatus;
  version: number;
  requiredSeconds?: number;
  reportedSeconds?: number;
  autoApproved?: boolean;
}

const MAX_NOTE_LENGTH = 2000;

const LOCK_ROW_SQL = `
  SELECT id, status, version FROM timesheets
   WHERE user_id = $1 AND organization_id = $2 AND week_start = $3::date
   FOR UPDATE`;

const EVENT_SQL = `
  INSERT INTO timesheet_events (timesheet_id, action, actor_id, comment, created_at)
  VALUES ($1, $2, $3, $4, clock_timestamp())`;

function assertVersion(expected: number | undefined, actual: number): void {
  if (expected !== undefined && expected !== actual) {
    throw new TimesheetApiError(409, "STALE_VERSION", "This week was changed by someone else. Reload and try again.", {
      version: actual,
    });
  }
}

function cleanNote(note: string | null | undefined): string | null {
  if (note == null) return null;
  const trimmed = String(note).trim();
  if (trimmed.length > MAX_NOTE_LENGTH) {
    throw new TimesheetApiError(400, "NOTE_TOO_LONG", `The note can be at most ${MAX_NOTE_LENGTH} characters.`);
  }
  return trimmed || null;
}

/**
 * POST /my/:week/submit.
 *
 * Protocol (it must match the cell-save path, which share-locks this row before writing a log):
 * 1. get-or-create the week's row; 2. SELECT ... FOR UPDATE on it in this transaction; 3. recompute the
 * numbers only after the lock; 4. check the rules. A log saved before the lock is counted; one saved
 * after it waits for the commit and is then refused (409 TIMESHEET_LOCKED). No log is left uncounted.
 */
export async function submitWeek(
  user: IPassportSession,
  weekParam: string | undefined,
  input: SubmitInput = {}
): Promise<TimesheetTransition> {
  const userId = user.id as string;
  const orgId = user.organization_id as string;
  const note = cleanNote(input.note);

  const reason = await getNoTimesheetReason(userId, orgId);
  if (reason) throw timesheetsNotEnabled(reason);
  const resolved = await resolveRequestedWeek({ userId, orgId }, weekParam, db, new Date(), { allowSubmitted: true });

  const client = await db.connect();
  let timesheetId = "";
  let outcome: TimesheetTransition;
  let wasRejected = false;
  try {
    await client.query("BEGIN");

    // Steps 1 and 3 both read through getUserWeekHours, which creates the open row when it is missing
    // (and none for a week before approvals started).
    const settings = await getTimesheetSettings(orgId, client);
    const first = await getUserWeekHours(userId, orgId, resolved.weekStart, { db: client });
    if (!first.hasTimesheet) throw timesheetsNotEnabled(first.reason);
    if (!first.timesheet) {
      throw new TimesheetApiError(409, "INVALID_STATE", SUBMIT_BLOCK_MESSAGES.INVALID_STATE, { status: "approved" });
    }

    // Step 2: the row lock. Everything below reads the week as it is after this point.
    const locked = (await client.query(LOCK_ROW_SQL, [userId, orgId, first.weekStart])).rows[0];
    timesheetId = locked.id as string;
    const status = locked.status as TimesheetStatus;
    const version = Number(locked.version);
    assertVersion(input.version, version);
    wasRejected = status === "rejected";

    // Step 3: numbers after the lock.
    const week = await getUserWeekHours(userId, orgId, resolved.weekStart, { db: client });
    if (!week.hasTimesheet) throw timesheetsNotEnabled(week.reason);
    const timerRunning = await hasRunningTimerInWeek(userId, orgId, week.weekStart, client);

    const block = getSubmitBlock({
      status,
      weekStart: week.weekStart,
      today: resolved.today,
      timerRunning,
      requiredSeconds: week.requiredSeconds,
      reportedSeconds: week.reportedSeconds,
      strictSubmit: settings.strictSubmit,
    });
    if (block) {
      throw new TimesheetApiError(
        block === "INVALID_STATE" ? 409 : 422,
        block,
        SUBMIT_BLOCK_MESSAGES[block],
        block === "INVALID_STATE" ? { status } : { requiredSeconds: week.requiredSeconds, reportedSeconds: week.reportedSeconds }
      );
    }

    // Auto-approve only when nobody besides the person can approve this week.
    const autoApproved = !(await hasOtherApprover(userId, orgId, client));
    const nextStatus: TimesheetStatus = autoApproved ? "approved" : "submitted";

    // The previous rejection (reason, who, when) stays on the row for the approver view.
    const updated = await client.query(
      `UPDATE timesheets
          SET status = $2::timesheet_status,
              required_seconds = $3,
              reported_seconds = $4,
              version = version + 1,
              submitted_at = now(),
              submitted_by = $5,
              submit_note = $6,
              decided_at = CASE WHEN $7::boolean THEN now() ELSE decided_at END,
              updated_at = now()
        WHERE id = $1
        RETURNING version`,
      [timesheetId, nextStatus, week.requiredSeconds, week.reportedSeconds, userId, note, autoApproved]
    );

    await client.query(EVENT_SQL, [timesheetId, wasRejected ? "resubmitted" : "submitted", userId, note]);
    if (autoApproved) {
      await client.query(EVENT_SQL, [timesheetId, "auto_approved", userId, "Nobody else can approve this week."]);
    }

    await client.query("COMMIT");
    outcome = {
      weekStart: week.weekStart,
      status: nextStatus,
      version: Number(updated.rows[0].version),
      requiredSeconds: week.requiredSeconds,
      reportedSeconds: week.reportedSeconds,
      autoApproved,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await notifyTimesheetEvent({
    event: outcome.autoApproved ? "auto_approved" : wasRejected ? "resubmitted" : "submitted",
    timesheetId,
    userId,
    organizationId: orgId,
    weekStart: outcome.weekStart,
  });
  return outcome;
}

/** POST /my/:week/recall. Only while the week is Submitted and nobody has decided yet. */
export async function recallWeek(
  user: IPassportSession,
  weekParam: string | undefined,
  input: { version?: number } = {}
): Promise<TimesheetTransition> {
  const userId = user.id as string;
  const orgId = user.organization_id as string;

  const reason = await getNoTimesheetReason(userId, orgId);
  if (reason) throw timesheetsNotEnabled(reason);
  const resolved = await resolveRequestedWeek({ userId, orgId }, weekParam, db, new Date(), { allowSubmitted: true });

  const client = await db.connect();
  let timesheetId = "";
  let outcome: TimesheetTransition;
  try {
    await client.query("BEGIN");

    // No row means the week was never opened or submitted: nothing to recall. The week service creates no row here.
    const locked = (await client.query(LOCK_ROW_SQL, [userId, orgId, resolved.weekStart])).rows[0];
    if (!locked) {
      throw new TimesheetApiError(409, "INVALID_STATE", SUBMIT_BLOCK_MESSAGES.INVALID_STATE, { status: "open" });
    }
    timesheetId = locked.id as string;
    const status = locked.status as TimesheetStatus;
    assertVersion(input.version, Number(locked.version));
    if (status !== "submitted") {
      throw new TimesheetApiError(409, "INVALID_STATE", "Only a submitted week that nobody has decided yet can be recalled.", { status });
    }

    // Back to open. The earlier rejection (if any) stays; the submission fields are cleared.
    const updated = await client.query(
      `UPDATE timesheets
          SET status = 'open',
              version = version + 1,
              submitted_at = NULL,
              submitted_by = NULL,
              submit_note = NULL,
              updated_at = now()
        WHERE id = $1
        RETURNING version`,
      [timesheetId]
    );
    await client.query(EVENT_SQL, [timesheetId, "recalled", userId, null]);
    await client.query("COMMIT");
    outcome = { weekStart: resolved.weekStart, status: "open", version: Number(updated.rows[0].version) };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await notifyTimesheetEvent({ event: "recalled", timesheetId, userId, organizationId: orgId, weekStart: outcome.weekStart });
  return outcome;
}
