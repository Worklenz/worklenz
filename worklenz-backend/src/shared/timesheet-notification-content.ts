import moment from "moment-timezone";
import type { TimesheetNotifyEvent } from "../services/timesheets/notify-hook";
import { addDays } from "./task-hours";

/** Pure rules and wording for timesheet notifications (S10). No database, no clock. */

export const TIMESHEET_NOTIFICATION_TYPES = {
  SUBMITTED: "TIMESHEET_SUBMITTED",
  APPROVED: "TIMESHEET_APPROVED",
  REJECTED: "TIMESHEET_REJECTED",
  REOPENED: "TIMESHEET_REOPENED",
  REMINDER: "TIMESHEET_REMINDER",
  AUTO_APPROVED: "TIMESHEET_AUTO_APPROVED",
} as const;

export type TimesheetEmailKind = "submitted" | "approved" | "rejected" | "reopened" | "reminder";

/**
 * "Sat 14 Nov – Fri 20 Nov 2026". `weekStart` is the stored week_start, which was worked out with the
 * org's week start in the member's timezone, so these are the member's own calendar days.
 */
export function formatWeekRange(weekStart: string): string {
  const start = moment.utc(weekStart, "YYYY-MM-DD");
  const end = moment.utc(addDays(weekStart, 6), "YYYY-MM-DD");
  const startFormat = start.year() === end.year() ? "ddd D MMM" : "ddd D MMM YYYY";
  return `${start.format(startFormat)} – ${end.format("ddd D MMM YYYY")}`;
}

/** Hours with at most two decimals: 32, 37.5. */
export const formatHours = (seconds: number): string => String(Math.round((seconds / 3600) * 100) / 100);

const TIMESHEET_PATH = "/worklenz/home/my-timesheet";

/** Where the member lands: their week. */
export const memberWeekPath = (weekStart: string): string => `${TIMESHEET_PATH}?week=${weekStart}`;

/** The approvals queue of a week. */
export const approvalsWeekPath = (weekStart: string): string => `${TIMESHEET_PATH}?tab=approvals&week=${weekStart}`;

/** Where an approver lands: the queue for that week with the review drawer open. */
export const approverWeekPath = (weekStart: string, timesheetId: string): string =>
  `${approvalsWeekPath(weekStart)}&open=${timesheetId}`;

/** An absolute link for an email, from FRONTEND_URL (the same default as shared/email-templates.ts). */
export function appUrl(path: string, frontendUrl = process.env.FRONTEND_URL): string {
  const raw = frontendUrl || "worklenz.com";
  const base = (raw.startsWith("http") ? raw : `https://${raw}`).replace(/\/+$/, "");
  return `${base}${path}`;
}

/** The email an event sends, if any. auto_approved is in-app only and recalled sends nothing. */
export function emailKindFor(event: TimesheetNotifyEvent): TimesheetEmailKind | null {
  switch (event) {
    case "submitted":
    case "resubmitted":
      return "submitted";
    case "approved":
    case "rejected":
    case "reopened":
      return event;
    case "reminded":
      return "reminder";
    default:
      return null;
  }
}

/**
 * The org switch overrides everything. A recipient may mute approval or reminder emails, but a
 * rejection always sends. Approval emails also need the org's "email on approve" setting.
 */
export function isEmailAllowed(input: {
  kind: TimesheetEmailKind;
  orgEmailEnabled: boolean;
  emailOnApprove: boolean;
  approvalEmailsMuted: boolean;
  reminderEmailsMuted: boolean;
}): boolean {
  if (!input.orgEmailEnabled) return false;
  switch (input.kind) {
    case "rejected":
      return true;
    case "reminder":
      return !input.reminderEmailsMuted;
    case "approved":
      return input.emailOnApprove && !input.approvalEmailsMuted;
    default:
      return !input.approvalEmailsMuted;
  }
}
