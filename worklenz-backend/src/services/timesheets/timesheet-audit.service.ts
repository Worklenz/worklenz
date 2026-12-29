import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { AUDIT_EVENT_TYPE } from "../../shared/audit-log-constants";
import { formatWeekRange } from "../../shared/timesheet-notification-content";
import { log_error } from "../../shared/utils";
import { actorFromSessionUser, logAuditEvent } from "../audit-log.service";

/**
 * Audit log entries for timesheet decisions and approver changes (S10b). Called after the action has
 * committed. It returns at once and never throws, so logging cannot delay or fail the action.
 * Settings changes are logged by settings-admin.service.ts (S9).
 */

export type TimesheetAuditEntry =
  | { action: "approved"; memberId: string; weekStart: string; from: string }
  | { action: "rejected" | "reopened"; memberId: string; weekStart: string; from: string; reason: string }
  | { action: "approver_added" | "approver_removed"; memberId: string; approverId: string };

const pending = new Set<Promise<void>>();

/** Resolves once the entries queued so far have been handed to the audit log. For tests. */
export async function flushTimesheetAudit(): Promise<void> {
  await Promise.all(Array.from(pending));
}

async function nameOf(userId: string): Promise<string> {
  const result = await db.query("SELECT name FROM users WHERE id = $1", [userId]);
  return (result.rows[0]?.name as string | undefined) || "Unknown member";
}

async function describe(entry: TimesheetAuditEntry) {
  const member = await nameOf(entry.memberId);
  if ("approverId" in entry) {
    const approver = await nameOf(entry.approverId);
    const added = entry.action === "approver_added";
    return {
      eventType: added ? AUDIT_EVENT_TYPE.TIMESHEET_APPROVER_ADDED.id : AUDIT_EVENT_TYPE.TIMESHEET_APPROVER_REMOVED.id,
      description: `Timesheet approver ${approver} ${added ? "added for" : "removed from"} ${member}`,
      oldValue: added ? null : approver,
      newValue: added ? approver : null,
    };
  }
  const week = `${member}, ${formatWeekRange(entry.weekStart)}`;
  if (!("reason" in entry)) {
    return {
      eventType: AUDIT_EVENT_TYPE.TIMESHEET_APPROVED.id,
      description: `Timesheet approved: ${week}`,
      oldValue: entry.from,
      newValue: "approved",
    };
  }
  const rejected = entry.action === "rejected";
  return {
    eventType: rejected ? AUDIT_EVENT_TYPE.TIMESHEET_REJECTED.id : AUDIT_EVENT_TYPE.TIMESHEET_REOPENED.id,
    description: `Timesheet ${entry.action}: ${week}. Reason: ${entry.reason}`,
    oldValue: entry.from,
    newValue: rejected ? "rejected" : "open",
  };
}

export function auditTimesheet(user: IPassportSession, entry: TimesheetAuditEntry): void {
  const job: Promise<void> = describe(entry)
    .then(details =>
      logAuditEvent({ organizationId: user.organization_id as string, actor: actorFromSessionUser(user), ...details })
    )
    .catch(error => log_error(error))
    .finally(() => pending.delete(job));
  pending.add(job);
}
