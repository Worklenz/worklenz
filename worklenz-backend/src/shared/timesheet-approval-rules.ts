import moment from "moment-timezone";
import { computeWeekBounds } from "./timesheet-week";
import { TimesheetStatus } from "./timesheet-week.types";

/** Pure rules of the approver actions (S6). No database. */

export const isDecided = (status: TimesheetStatus): boolean => status === "approved" || status === "rejected";

export type DecisionConflict = "ALREADY_DECIDED" | "STALE_VERSION" | "INVALID_STATE";

/**
 * Why an approver action cannot run on the row as it is now (read under its lock), or null. A caller who
 * is behind a decision is told it was decided.
 */
export function getDecisionConflict(input: {
  status: TimesheetStatus;
  version: number;
  expectedVersion: number;
  allowed: readonly TimesheetStatus[];
}): DecisionConflict | null {
  if (input.expectedVersion !== input.version) return isDecided(input.status) ? "ALREADY_DECIDED" : "STALE_VERSION";
  if (input.allowed.includes(input.status)) return null;
  return isDecided(input.status) ? "ALREADY_DECIDED" : "INVALID_STATE";
}

/** Seconds missing from a week; 0 when it is complete or over. */
export const missingSeconds = (requiredSeconds: number, reportedSeconds: number): number =>
  Math.max(0, requiredSeconds - reportedSeconds);

export type ReopenBlock = "SELF_APPROVAL" | "NOT_APPROVER" | "REOPEN_WINDOW_CLOSED";

/**
 * Who may reopen an approved week. The person only when it was auto-approved; an Owner or Admin at any
 * age; a Team Lead or optional approver inside the back window.
 */
export function getReopenBlock(input: {
  isSelf: boolean;
  autoApproved: boolean;
  canApprove: boolean;
  isAdmin: boolean;
  inBackWindow: boolean;
}): ReopenBlock | null {
  if (input.isSelf) return input.autoApproved ? null : "SELF_APPROVAL";
  if (!input.canApprove) return "NOT_APPROVER";
  if (input.isAdmin || input.inBackWindow) return null;
  return "REOPEN_WINDOW_CLOSED";
}

/** When the week is due: the offset counts from the first instant after the week, in the member's timezone. */
export const getSubmitDue = (periodEnd: Date, timezone: string, offsetMinutes: number): moment.Moment =>
  moment(periodEnd).tz(timezone).add(offsetMinutes, "minutes");

/** When approvers should have decided the week: the same rule, counted in the approver's timezone. */
export const getApprovalDue = (weekStart: string, timezone: string, offsetMinutes: number): moment.Moment =>
  getSubmitDue(computeWeekBounds(weekStart, timezone).periodEnd, timezone, offsetMinutes);
