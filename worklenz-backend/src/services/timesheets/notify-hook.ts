/**
 * Single place where timesheet events notify people (S10 fills it in). A no-op for now, so submit,
 * recall and auto-approve already call it at the right moment, after the transaction commits.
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

export async function notifyTimesheetEvent(_payload: TimesheetNotifyPayload): Promise<void> {
  // Intentionally empty until S10.
}
