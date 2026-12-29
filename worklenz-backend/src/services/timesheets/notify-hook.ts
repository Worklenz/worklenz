import {
  ApproverDigest,
  dispatchApproverDigest,
  dispatchMemberReminder,
  dispatchTimesheetEvent,
  MemberReminder,
} from "./timesheet-notifications.service";

/**
 * Single place where timesheet events notify people. The services call it after their transaction
 * commits. It never throws.
 */
export type TimesheetNotifyEvent =
  | "submitted"
  | "resubmitted"
  | "recalled"
  | "auto_approved"
  | "approved"
  | "rejected"
  | "reopened"
  | "reminded";

export interface TimesheetNotifyPayload {
  event: TimesheetNotifyEvent;
  timesheetId: string;
  userId: string;
  organizationId: string;
  weekStart: string;
  /** Who did it, when it was not the week's owner (approve, reject, reopen, remind). */
  actorId?: string;
}

export async function notifyTimesheetEvent(payload: TimesheetNotifyPayload): Promise<void> {
  await dispatchTimesheetEvent(payload);
}

export async function notifyApproverDigest(digest: ApproverDigest): Promise<void> {
  await dispatchApproverDigest(digest);
}

export async function notifyMemberReminder(reminder: MemberReminder): Promise<void> {
  await dispatchMemberReminder(reminder);
}
