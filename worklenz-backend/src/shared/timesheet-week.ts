import moment from "moment-timezone";
import { addDays, createWorkingCalendar, enumerateDays } from "./task-hours";
import {
  DayHours,
  HolidayRow,
  LeaveRow,
  PendingLeaveDay,
  WeekBounds,
  WeekHours,
  WeekHoursInput,
} from "./timesheet-week.types";

/**
 * Pure week maths for timesheets (S2). No database, no clock.
 *
 * The working-day and holiday rule is the one in shared/task-hours.ts (holidays win over working
 * weekdays). The capacity SQL function is not used: it takes a team member and subtracts leave,
 * while a timesheet counts leave as reported time.
 */

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SECONDS_PER_HOUR = 3600;

export const hoursToSeconds = (hours: number): number => Math.round(hours * SECONDS_PER_HOUR);

export function assertDay(day: string): void {
  if (!DAY_PATTERN.test(day) || !moment.utc(day, "YYYY-MM-DD", true).isValid()) {
    throw new Error(`Invalid day "${day}", expected YYYY-MM-DD`);
  }
}

/** The first day of the week (0 = Sunday .. 6 = Saturday) that contains `day`. */
export function snapToWeekStart(day: string, weekStartDay: number): string {
  assertDay(day);
  const weekday = moment.utc(day, "YYYY-MM-DD").day();
  return addDays(day, -((weekday - weekStartDay + 7) % 7));
}

/** The local calendar day of an instant in a time zone. */
export const localDay = (instant: Date | string, timezone: string): string =>
  moment.tz(instant, timezone).format("YYYY-MM-DD");

/** True for a name moment-timezone knows. */
export const isValidTimezone = (name: string | null | undefined): name is string =>
  !!name && moment.tz.zone(name) !== null;

/**
 * Seven local days from `weekStart`, and the instants they span in `timezone`.
 * Built from local midnights, so a DST week is 167 or 169 hours but still 7 local days.
 */
export function computeWeekBounds(weekStart: string, timezone: string): WeekBounds {
  assertDay(weekStart);
  if (!isValidTimezone(timezone)) throw new Error(`Unknown time zone "${timezone}"`);
  const days = enumerateDays(weekStart, addDays(weekStart, 6));
  return {
    weekStart,
    weekEnd: days[6],
    days,
    periodStart: moment.tz(weekStart, "YYYY-MM-DD", timezone).startOf("day").toDate(),
    periodEnd: moment.tz(addDays(weekStart, 7), "YYYY-MM-DD", timezone).startOf("day").toDate(),
    timezone,
  };
}

/** Holidays that fall on each of `days`: an exact date, or a recurring one on the same month and day. */
export function resolveHolidays(days: string[], rows: HolidayRow[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const day of days) {
    const exact = rows.find(row => row.date === day);
    const match = exact ?? rows.find(row => row.isRecurring && row.date.slice(5) === day.slice(5));
    if (match) result.set(day, match.name);
  }
  return result;
}

function leaveSecondsForDay(row: LeaveRow, hoursPerDay: number): number {
  if (row.isFullDay || row.hoursOff == null) return hoursToSeconds(hoursPerDay);
  return hoursToSeconds(Math.min(Math.max(row.hoursOff, 0), hoursPerDay));
}

/**
 * Per day, the larger leave value across rows (the same leave booked in two teams counts once).
 * Days outside `days`, non-working days and holidays are dropped.
 */
function leaveByDay(
  rows: LeaveRow[],
  status: LeaveRow["status"],
  days: Set<string>,
  isCountable: (day: string) => boolean,
  hoursPerDay: number
): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of rows) {
    if (row.status !== status) continue;
    const seconds = leaveSecondsForDay(row, hoursPerDay);
    for (const day of enumerateDays(row.startDate, row.endDate)) {
      if (!days.has(day) || !isCountable(day)) continue;
      result.set(day, Math.max(result.get(day) ?? 0, seconds));
    }
  }
  return result;
}

/**
 * Required, reported and submit rules for one person-week.
 *
 * required = (weekly_hours, else hours_per_day x working days)
 *            - hours_per_day for each holiday on a working day
 *            - approved leave on countable days, only when count_time_off is OFF; never below 0
 * reported = logs (by local day) + approved leave on countable days, only when count_time_off is ON
 */
export function computeWeekHours(input: WeekHoursInput): WeekHours {
  const { bounds, hoursPerDay, countTimeOff, strictSubmit } = input;
  const weekdayCalendar = createWorkingCalendar({ workingDays: input.workingDays });
  const holidays = resolveHolidays(bounds.days, input.holidayRows);
  const calendar = createWorkingCalendar({ workingDays: input.workingDays, holidays: holidays.keys() });
  const daySet = new Set(bounds.days);

  const loggedByDay = new Map<string, number>();
  for (const log of input.logs) {
    const day = localDay(log.createdAt, bounds.timezone);
    if (daySet.has(day)) loggedByDay.set(day, (loggedByDay.get(day) ?? 0) + Math.round(log.seconds));
  }

  const approved = leaveByDay(input.leave, "approved", daySet, day => calendar.isWorkingDay(day), hoursPerDay);
  const pending = leaveByDay(input.leave, "pending", daySet, day => calendar.isWorkingDay(day), hoursPerDay);

  const days: DayHours[] = bounds.days.map(date => ({
    date,
    isWorkingDay: weekdayCalendar.isWorkingDay(date),
    isHoliday: holidays.has(date),
    holidayName: holidays.get(date) ?? null,
    loggedSeconds: loggedByDay.get(date) ?? 0,
    leaveSeconds: approved.get(date) ?? 0,
  }));

  const workingWeekdays = days.filter(day => day.isWorkingDay).length;
  const holidaysOnWorkingDays = days.filter(day => day.isWorkingDay && day.isHoliday).length;
  const baseSeconds = input.weeklyHours != null
    ? hoursToSeconds(input.weeklyHours)
    : hoursToSeconds(hoursPerDay) * workingWeekdays;

  const loggedSeconds = days.reduce((sum, day) => sum + day.loggedSeconds, 0);
  const approvedLeaveSeconds = days.reduce((sum, day) => sum + day.leaveSeconds, 0);
  const leaveSeconds = countTimeOff ? approvedLeaveSeconds : 0;

  const requiredBreakdown = {
    baseSeconds,
    holidaySeconds: holidaysOnWorkingDays * hoursToSeconds(hoursPerDay),
    leaveSeconds: countTimeOff ? 0 : approvedLeaveSeconds,
  };
  const requiredSeconds = Math.max(
    0,
    baseSeconds - requiredBreakdown.holidaySeconds - requiredBreakdown.leaveSeconds
  );
  const reportedSeconds = loggedSeconds + leaveSeconds;

  const withinRequired = reportedSeconds <= requiredSeconds;
  const hasTime = reportedSeconds > 0 || requiredSeconds === 0;
  const canSubmit = hasTime && withinRequired && (!strictSubmit || reportedSeconds === requiredSeconds);

  const pendingLeave: PendingLeaveDay[] = Array.from(pending, ([date, seconds]) => ({ date, seconds })).sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  return {
    countTimeOff,
    dailySeconds: hoursToSeconds(hoursPerDay),
    requiredBreakdown,
    days,
    holidays: Array.from(holidays, ([date, name]) => ({ date, name })),
    requiredSeconds,
    loggedSeconds,
    leaveSeconds,
    pendingLeave,
    reportedSeconds,
    availableSeconds: requiredSeconds - reportedSeconds,
    canSubmit,
    strictSubmit,
  };
}
