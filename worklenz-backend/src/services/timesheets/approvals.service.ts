import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { getDecisionConflict, getReopenBlock, missingSeconds } from "../../shared/timesheet-approval-rules";
import { localDay } from "../../shared/timesheet-week";
import { TimesheetStatus } from "../../shared/timesheet-week.types";
import { log_error } from "../../shared/utils";
import { isValidUuid } from "../../shared/validation-helpers";
import { assertTimesheetsOn, notApprover, resolveApprovalWeek, timesheetNotFound } from "./approvals-queue.service";
import { canApprove, getApprovers } from "./approvers.service";
import { resolveRequestedWeek } from "./my-week.service";
import { notifyTimesheetEvent, TimesheetNotifyPayload } from "./notify-hook";
import { auditTimesheet } from "./timesheet-audit.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { getUserWeekHours, resolveMemberTimezone } from "./week.service";

/**
 * The approver actions (S6). Each one locks the week's row (SELECT ... FOR UPDATE) and only then checks
 * the version and status, so of two approvers the first one wins and the other is told who did.
 */

const MAX_REASON_LENGTH = 2000;
export const MAX_BULK_ITEMS = 100;
export const MAX_REMIND_USERS = 200;

export interface DecisionInput {
  version?: number;
  /** The totals on the approver's screen. When sent, they must still be the week's totals. */
  requiredSeconds?: number;
  reportedSeconds?: number;
  /** Approve a week that has hours missing. */
  confirmShort?: boolean;
}

export interface DecisionOutcome {
  id: string;
  status: TimesheetStatus;
  version: number;
  short?: boolean;
}

interface LockedRow {
  id: string;
  userId: string;
  weekStart: string;
  status: TimesheetStatus;
  version: number;
  decidedById: string | null;
  decidedAt: Date | null;
}

const LOCK_SQL = `
  SELECT id, user_id, week_start::text AS week_start, status, version, decided_by, decided_at
    FROM timesheets
   WHERE id = $1 AND organization_id = $2
   FOR UPDATE`;

const EVENT_SQL = `
  INSERT INTO timesheet_events (timesheet_id, action, actor_id, comment, metadata, created_at)
  VALUES ($1, $2, $3, $4, $5::jsonb, clock_timestamp())`;

const LAST_DECISION_SQL = `
  SELECT e.action, e.actor_id, u.name AS actor_name, e.created_at
    FROM timesheet_events e
    LEFT JOIN users u ON u.id = e.actor_id
   WHERE e.timesheet_id = $1 AND e.action IN ('approved', 'rejected', 'auto_approved')
   ORDER BY e.created_at DESC, e.id DESC
   LIMIT 1`;

type Client = Awaited<ReturnType<typeof db.connect>>;

async function inTransaction<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function lockRow(client: Client, timesheetId: string, orgId: string): Promise<LockedRow> {
  if (!isValidUuid(timesheetId)) throw timesheetNotFound();
  const row = (await client.query(LOCK_SQL, [timesheetId, orgId])).rows[0];
  if (!row) throw timesheetNotFound();
  return {
    id: row.id,
    userId: row.user_id,
    weekStart: row.week_start,
    status: row.status,
    version: Number(row.version),
    decidedById: row.decided_by ?? null,
    decidedAt: row.decided_at ?? null,
  };
}

/** Throws the 409 for a row that moved on. ALREADY_DECIDED names who decided and when. */
async function assertActionable(
  client: Client,
  row: LockedRow,
  expectedVersion: number,
  allowed: TimesheetStatus[]
): Promise<void> {
  const conflict = getDecisionConflict({ status: row.status, version: row.version, expectedVersion, allowed });
  if (!conflict) return;
  if (conflict !== "ALREADY_DECIDED") {
    const message =
      conflict === "STALE_VERSION"
        ? "This week was changed by someone else. Reload and try again."
        : "This cannot be done while the week is in its current state.";
    throw new TimesheetApiError(409, conflict, message, { status: row.status, version: row.version });
  }
  const last = (await client.query(LAST_DECISION_SQL, [row.id])).rows[0];
  const auto = last?.action === "auto_approved";
  const by: string | null = auto ? null : (last?.actor_name ?? null);
  const at = row.decidedAt ?? last?.created_at ?? null;
  throw new TimesheetApiError(409, "ALREADY_DECIDED", `This week was already ${row.status}${by ? ` by ${by}` : ""}.`, {
    status: row.status,
    version: row.version,
    auto,
    decidedBy: by,
    decidedById: auto ? null : (last?.actor_id ?? row.decidedById),
    decidedAt: at,
  });
}

/** Never your own week, then canApprove as things stand now. */
async function assertMayDecide(client: Client, actorId: string, row: LockedRow, orgId: string): Promise<void> {
  if (row.userId === actorId) {
    throw new TimesheetApiError(403, "SELF_APPROVAL", "You cannot decide your own timesheet.");
  }
  if (!(await canApprove(actorId, row.userId, orgId, client))) throw notApprover();
}

/** True when the week is not older than the back window, counted in its owner's timezone. */
async function isInBackWindow(client: Client, row: LockedRow, orgId: string): Promise<boolean> {
  const { window } = await resolveRequestedWeek({ userId: row.userId, orgId }, undefined, client);
  return row.weekStart >= window.earliest;
}

const badRequest = (code: string, message: string) => new TimesheetApiError(400, code, message);

/** Every approver action names the version it saw. */
function requireVersion(version: unknown): number {
  if (version === undefined || version === null) throw badRequest("VERSION_REQUIRED", "version is required.");
  if (!Number.isInteger(version) || (version as number) <= 0) {
    throw badRequest("INVALID_VERSION", "version must be a positive whole number.");
  }
  return version as number;
}

function requireReason(reason: unknown): string {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (!text) throw new TimesheetApiError(422, "REASON_REQUIRED", "Give a reason.");
  if (text.length > MAX_REASON_LENGTH) {
    throw new TimesheetApiError(400, "REASON_TOO_LONG", `The reason can be at most ${MAX_REASON_LENGTH} characters.`);
  }
  return text;
}

/** A notification must never fail a request that has already been committed. */
async function notify(payload: TimesheetNotifyPayload): Promise<void> {
  try {
    await notifyTimesheetEvent(payload);
  } catch (err) {
    log_error(err);
  }
}

/** POST /approvals/:id/approve. Only from Submitted. Stores the totals as approved. */
export async function approveTimesheet(user: IPassportSession, timesheetId: string, input: DecisionInput): Promise<DecisionOutcome> {
  const actorId = user.id as string;
  const orgId = user.organization_id as string;
  await assertTimesheetsOn(orgId);
  const expected = requireVersion(input.version);

  const { row, version, short } = await inTransaction(async client => {
    const locked = await lockRow(client, timesheetId, orgId);
    await assertMayDecide(client, actorId, locked, orgId);
    await assertActionable(client, locked, expected, ["submitted"]);

    const week = await getUserWeekHours(locked.userId, orgId, locked.weekStart, { db: client, createRow: false });
    if (!week.hasTimesheet) throw timesheetsNotEnabled(week.reason);
    const totals = { requiredSeconds: week.requiredSeconds, reportedSeconds: week.reportedSeconds };

    // Leave approved after the approver loaded the week moves the totals without moving the version.
    const changed = (seen: number | undefined, now: number) => seen !== undefined && seen !== now;
    if (changed(input.requiredSeconds, totals.requiredSeconds) || changed(input.reportedSeconds, totals.reportedSeconds)) {
      throw new TimesheetApiError(409, "TOTALS_CHANGED", "The hours of this week have changed. Check them and approve again.", totals);
    }
    const missing = missingSeconds(totals.requiredSeconds, totals.reportedSeconds);
    if (missing > 0 && input.confirmShort !== true) {
      throw new TimesheetApiError(422, "SHORT_NEEDS_CONFIRM", "This week has hours missing. Confirm to approve it.", {
        missingSeconds: missing,
      });
    }

    const updated = await client.query(
      `UPDATE timesheets
          SET status = 'approved', required_seconds = $2, reported_seconds = $3, decided_by = $4,
              decided_at = now(), rejection_reason = NULL, version = version + 1, updated_at = now()
        WHERE id = $1
        RETURNING version`,
      [locked.id, totals.requiredSeconds, totals.reportedSeconds, actorId]
    );
    const metadata = missing > 0 ? JSON.stringify({ short: true }) : null;
    await client.query(EVENT_SQL, [locked.id, "approved", actorId, null, metadata]);
    return { row: locked, version: Number(updated.rows[0].version), short: missing > 0 };
  });

  auditTimesheet(user, { action: "approved", memberId: row.userId, weekStart: row.weekStart, from: row.status });
  await notify({ event: "approved", timesheetId: row.id, userId: row.userId, organizationId: orgId, weekStart: row.weekStart, actorId });
  return { id: row.id, status: "approved", version, short };
}

/** POST /approvals/:id/reject. From Submitted, or from Approved while the week is inside the back window. */
export async function rejectTimesheet(
  user: IPassportSession,
  timesheetId: string,
  input: { version?: number; reason?: unknown }
): Promise<DecisionOutcome> {
  const actorId = user.id as string;
  const orgId = user.organization_id as string;
  await assertTimesheetsOn(orgId);
  const expected = requireVersion(input.version);
  const reason = requireReason(input.reason);

  const { row, version } = await inTransaction(async client => {
    const locked = await lockRow(client, timesheetId, orgId);
    await assertMayDecide(client, actorId, locked, orgId);
    await assertActionable(client, locked, expected, ["submitted", "approved"]);
    if (locked.status === "approved" && !(await isInBackWindow(client, locked, orgId))) {
      throw new TimesheetApiError(403, "REJECT_WINDOW_CLOSED", "This approved week is too old to reject. An Owner or Admin can reopen it.");
    }

    const updated = await client.query(
      `UPDATE timesheets
          SET status = 'rejected', rejection_reason = $2, decided_by = $3, decided_at = now(),
              version = version + 1, updated_at = now()
        WHERE id = $1
        RETURNING version`,
      [locked.id, reason, actorId]
    );
    await client.query(EVENT_SQL, [locked.id, "rejected", actorId, reason, null]);
    return { row: locked, version: Number(updated.rows[0].version) };
  });

  auditTimesheet(user, { action: "rejected", memberId: row.userId, weekStart: row.weekStart, from: row.status, reason });
  await notify({ event: "rejected", timesheetId: row.id, userId: row.userId, organizationId: orgId, weekStart: row.weekStart, actorId });
  return { id: row.id, status: "rejected", version };
}

/** POST /approvals/:id/reopen. Approved back to Open; see getReopenBlock for who may. */
export async function reopenTimesheet(
  user: IPassportSession,
  timesheetId: string,
  input: { version?: number; reason?: unknown }
): Promise<DecisionOutcome> {
  const actorId = user.id as string;
  const orgId = user.organization_id as string;
  await assertTimesheetsOn(orgId);
  const expected = requireVersion(input.version);
  const reason = requireReason(input.reason);

  const { row, version } = await inTransaction(async client => {
    const locked = await lockRow(client, timesheetId, orgId);
    const isSelf = locked.userId === actorId;
    const approvers = await getApprovers(locked.userId, orgId, client);
    const block = getReopenBlock({
      isSelf,
      autoApproved: isSelf && (await client.query(LAST_DECISION_SQL, [locked.id])).rows[0]?.action === "auto_approved",
      canApprove: !isSelf && (await canApprove(actorId, locked.userId, orgId, client)),
      isAdmin: approvers.owner === actorId || approvers.admins.includes(actorId),
      inBackWindow: await isInBackWindow(client, locked, orgId),
    });
    if (block === "NOT_APPROVER") throw notApprover();
    if (block === "SELF_APPROVAL") {
      throw new TimesheetApiError(403, block, "You can reopen your own week only when it was approved automatically.");
    }
    if (block) throw new TimesheetApiError(403, block, "This week is too old to reopen. An Owner or Admin can reopen it.");
    await assertActionable(client, locked, expected, ["approved"]);

    const updated = await client.query(
      `UPDATE timesheets
          SET status = 'open', required_seconds = NULL, reported_seconds = NULL, submitted_at = NULL,
              submitted_by = NULL, submit_note = NULL, decided_at = NULL, decided_by = NULL,
              rejection_reason = NULL, version = version + 1, updated_at = now()
        WHERE id = $1
        RETURNING version`,
      [locked.id]
    );
    await client.query(EVENT_SQL, [locked.id, "reopened", actorId, reason, null]);
    return { row: locked, version: Number(updated.rows[0].version) };
  });

  auditTimesheet(user, { action: "reopened", memberId: row.userId, weekStart: row.weekStart, from: row.status, reason });
  await notify({ event: "reopened", timesheetId: row.id, userId: row.userId, organizationId: orgId, weekStart: row.weekStart, actorId });
  return { id: row.id, status: "open", version };
}

/** One item's refusal in a list reply. An unexpected error is logged and does not lose the other results. */
function refusal(err: unknown): { ok: false; statusCode: number; code: string; message: string } & Record<string, unknown> {
  if (err instanceof TimesheetApiError) {
    // `details.status` is the week's status, so the HTTP status goes under its own name.
    return { ...err.details, ok: false, statusCode: err.status, code: err.code, message: err.message };
  }
  log_error(err);
  return { ok: false, statusCode: 500, code: "FAILED", message: "Something went wrong. Try again." };
}

/** POST /approvals/bulk-approve. Each item is its own transaction, so one refusal leaves the others. */
export async function bulkApprove(user: IPassportSession, input: { items?: unknown; confirmShort?: unknown }) {
  await assertTimesheetsOn(user.organization_id as string);
  const items = input.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_BULK_ITEMS) {
    throw badRequest("INVALID_ITEMS", `items must be a list of 1 to ${MAX_BULK_ITEMS} timesheets.`);
  }
  const results = [];
  for (const item of items) {
    const id = typeof item?.id === "string" ? item.id : "";
    try {
      const outcome = await approveTimesheet(user, id, {
        version: item?.version,
        requiredSeconds: item?.requiredSeconds,
        reportedSeconds: item?.reportedSeconds,
        confirmShort: input.confirmShort === true,
      });
      results.push({ ok: true as const, ...outcome });
    } catch (err) {
      results.push({ id, ...refusal(err) });
    }
  }
  return { results, allApproved: results.every(r => r.ok) };
}

async function remindOne(actorId: string, orgId: string, userId: string, weekStart: string, now: Date) {
  return inTransaction(async client => {
    if (!isValidUuid(userId) || !(await canApprove(actorId, userId, orgId, client))) throw notApprover();

    // No reminder for a week the member cannot open (WEEK_OUT_OF_RANGE).
    await resolveRequestedWeek({ userId, orgId }, weekStart, client, now, { allowSubmitted: true });

    // Creates the open row when there is none (it holds last_reminded_at); a refusal rolls that back.
    const week = await getUserWeekHours(userId, orgId, weekStart, { db: client });
    if (!week.hasTimesheet) throw timesheetsNotEnabled(week.reason);
    if (!week.timesheet) {
      throw new TimesheetApiError(409, "NOT_PENDING", "This week does not need to be submitted.");
    }
    const row = (
      await client.query("SELECT status, last_reminded_at FROM timesheets WHERE id = $1 FOR UPDATE", [week.timesheet.id])
    ).rows[0];
    if (row.status !== "open" && row.status !== "rejected") {
      throw new TimesheetApiError(409, "NOT_PENDING", "This week is not waiting to be submitted.", { status: row.status });
    }
    // Once per day, by the member's calendar.
    const { timezone } = await resolveMemberTimezone(client, userId, process.env);
    if (row.last_reminded_at && localDay(row.last_reminded_at, timezone) === localDay(now, timezone)) {
      throw new TimesheetApiError(409, "ALREADY_SENT", "A reminder was already sent today.", { lastRemindedAt: row.last_reminded_at });
    }
    await client.query("UPDATE timesheets SET last_reminded_at = $2, updated_at = now() WHERE id = $1", [week.timesheet.id, now]);
    await client.query(EVENT_SQL, [week.timesheet.id, "reminded", actorId, null, null]);
    return week.timesheet.id;
  });
}

/** POST /approvals/remind. One result per user. */
export async function remindMembers(user: IPassportSession, input: { week?: unknown; userIds?: unknown }, now = new Date()) {
  const actorId = user.id as string;
  const orgId = user.organization_id as string;
  await assertTimesheetsOn(orgId);
  const { userIds } = input;
  if (!Array.isArray(userIds) || userIds.length === 0 || userIds.length > MAX_REMIND_USERS) {
    throw badRequest("INVALID_USERS", `userIds must be a list of 1 to ${MAX_REMIND_USERS} users.`);
  }
  if (typeof input.week !== "string" || !input.week) throw badRequest("INVALID_WEEK", "week must be a date in the form YYYY-MM-DD.");
  const { weekStart } = await resolveApprovalWeek(actorId, orgId, input.week);

  const results = [];
  for (const userId of Array.from(new Set(userIds.map(String)))) {
    try {
      const timesheetId = await remindOne(actorId, orgId, userId, weekStart, now);
      await notify({ event: "reminded", timesheetId, userId, organizationId: orgId, weekStart, actorId });
      results.push({ userId, ok: true as const });
    } catch (err) {
      results.push({ userId, ...refusal(err) });
    }
  }
  return { weekStart, results };
}
