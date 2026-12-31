import { createWorkingCalendar, enumerateDays } from '@/utils/task-hours';

export interface OrgCalendar {
  /** The days the calendar was loaded for (inclusive). Outside it, the organization's holidays are unknown. */
  from: string;
  to: string;
  workingDays: string[];
  holidays: string[];
}

/**
 * How many days a time off takes from the working week: weekends and holidays do not count.
 * Falls back to every calendar day when the calendar is unknown for those dates.
 */
export function timeOffLengthInDays(start: string, end: string, calendar?: OrgCalendar | null): number {
  const days = enumerateDays(start, end);
  if (!days.length) return 0;
  if (!calendar || start < calendar.from || end > calendar.to) return days.length;

  const cal = createWorkingCalendar({ workingDays: calendar.workingDays, holidays: calendar.holidays });
  return days.filter(day => cal.isWorkingDay(day)).length;
}
