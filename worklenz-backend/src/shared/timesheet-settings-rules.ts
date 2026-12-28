import { TimesheetApiError } from "../services/timesheets/timesheet-errors";

/**
 * Validation of the timesheet settings (S9). A deadline is stored as minutes from the first instant after
 * the week, so -1 is 23:59 on its last day.
 */

const DAY = 1440;
const WEEK = 7 * DAY;
/** The submission deadline falls in the seven days that start on the week's last day. */
export const SUBMIT_OFFSET_MIN = -DAY;
export const SUBMIT_OFFSET_MAX = SUBMIT_OFFSET_MIN + WEEK - 1;
/** The approval deadline is at most a week (less a minute) after the latest submission deadline. */
export const APPROVAL_OFFSET_MAX = SUBMIT_OFFSET_MAX + WEEK - 1;

export interface OrgTimesheetSettings {
  enabled: boolean;
  weekStartDay: number;
  weeklyHours: number | null;
  countTimeOff: boolean;
  strictSubmit: boolean;
  submitDeadlineOffsetMin: number;
  approvalDeadlineOffsetMin: number;
  backWeeks: number;
  forwardWeeks: number;
  maxOptionalApprovers: number;
  emailEnabled: boolean;
  emailOnApprove: boolean;
  autoRemindMembers: boolean;
  autoRemindApprovers: boolean;
  lockApproved: boolean;
  reportsApprovedOnly: boolean;
}

export type SettingName = keyof OrgTimesheetSettings;

export const invalidSetting = (field: string, message: string): TimesheetApiError =>
  new TimesheetApiError(422, "INVALID_SETTING", message, { field });

type Check = (value: unknown, field: string) => unknown;

const flag: Check = (value, field) => {
  if (typeof value !== "boolean") throw invalidSetting(field, `${field} must be true or false.`);
  return value;
};

const whole = (min: number, max: number): Check => (value, field) => {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw invalidSetting(field, `${field} must be a whole number from ${min} to ${max}.`);
  }
  return value;
};

/** Hours in a week, or null. Rounded to the two decimals the column keeps. */
export const weeklyHoursValue = (value: unknown, field: string): number | null => {
  if (value === null) return null;
  const hours = typeof value === "number" ? Math.round(value * 100) / 100 : NaN;
  if (!(hours > 0 && hours <= 168)) throw invalidSetting(field, `${field} must be more than 0 and at most 168.`);
  return hours;
};

const CHECKS: Record<SettingName, Check> = {
  enabled: flag,
  weekStartDay: whole(0, 6),
  weeklyHours: weeklyHoursValue,
  countTimeOff: flag,
  strictSubmit: flag,
  submitDeadlineOffsetMin: whole(SUBMIT_OFFSET_MIN, SUBMIT_OFFSET_MAX),
  approvalDeadlineOffsetMin: whole(SUBMIT_OFFSET_MIN, APPROVAL_OFFSET_MAX),
  backWeeks: whole(0, 12),
  forwardWeeks: whole(0, 12),
  maxOptionalApprovers: whole(0, 10),
  emailEnabled: flag,
  emailOnApprove: flag,
  autoRemindMembers: flag,
  autoRemindApprovers: flag,
  lockApproved: flag,
  reportsApprovedOnly: flag,
};

/** The body of a settings update: only known fields, each valid on its own. */
export function parseSettingsUpdate(body: unknown): Partial<OrgTimesheetSettings> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidSetting("body", "Send the settings to change.");
  const update: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(body)) {
    if (!Object.prototype.hasOwnProperty.call(CHECKS, field)) throw invalidSetting(field, `${field} is not a timesheet setting.`);
    update[field] = CHECKS[field as SettingName](value, field);
  }
  return update as Partial<OrgTimesheetSettings>;
}

/** Checked on the settings as they would be after the update. */
export function assertDeadlineOrder(settings: OrgTimesheetSettings): void {
  if (settings.submitDeadlineOffsetMin > settings.approvalDeadlineOffsetMin) {
    throw new TimesheetApiError(422, "DEADLINE_ORDER", "The approval deadline cannot be before the submission deadline.", {
      field: "approvalDeadlineOffsetMin",
    });
  }
}

/** A plan without approvals may still turn timesheets off, and nothing else. */
export const isTurnOffOnly = (body: unknown): boolean =>
  !!body && typeof body === "object" && Object.keys(body).length === 1 && (body as { enabled?: unknown }).enabled === false;
