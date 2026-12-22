/** An expected refusal from a timesheet API: the HTTP status, a stable code for the client, and a message. */
export class TimesheetApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "TimesheetApiError";
  }

  toBody(): Record<string, unknown> {
    return { code: this.code, ...this.details };
  }
}

/** Approvals are off for the org, or the person is exempt or a guest: one answer for every endpoint. */
export const timesheetsNotEnabled = (reason: string): TimesheetApiError =>
  new TimesheetApiError(404, "TIMESHEETS_NOT_ENABLED", "Timesheets are not enabled for this account.", { reason });
