import moment, { Moment } from "moment";
import db from "../../config/db";

export interface UtilizationThresholds {
  min: number;
  max: number;
}

export const DEFAULT_UTILIZATION_THRESHOLDS: UtilizationThresholds = { min: 90, max: 110 };

export type UtilizationState = "under" | "optimal" | "over";

export function utilizationState(percent: number, thresholds: UtilizationThresholds): UtilizationState {
  if (percent < thresholds.min) return "under";
  if (percent > thresholds.max) return "over";
  return "optimal";
}

/** State of logged time against expected hours; time logged with nothing expected is over. */
export function capacityState(loggedSeconds: number, capacityHours: number, thresholds: UtilizationThresholds): UtilizationState {
  if (capacityHours <= 0) return loggedSeconds > 0 ? "over" : utilizationState(0, thresholds);
  return utilizationState((loggedSeconds / (capacityHours * 3600)) * 100, thresholds);
}

/**
 * The last day whose capacity counts towards utilization: completed days only,
 * except that a range starting today is measured against today. Null when the
 * whole range is in the future.
 */
export function capacityThroughDate(from: string, to: string, today: string): string | null {
  if (to < today) return to;
  if (from < today) return moment.utc(today).subtract(1, "day").format("YYYY-MM-DD");
  return from === today ? today : null;
}

interface WorkingDays {
  monday: boolean; tuesday: boolean; wednesday: boolean; thursday: boolean;
  friday: boolean; saturday: boolean; sunday: boolean;
}

export interface TeamCapacityConfig {
  teamName: string;
  workingDays: WorkingDays;
  hoursPerDay: number;
  holidays: Set<string>;
  thresholds: UtilizationThresholds;
}

export interface TimeOffEntry {
  start: string;
  end: string;
  isFullDay: boolean;
  hoursOff: number;
}

const ISO_WEEKDAYS: (keyof WorkingDays)[] =
  ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

const DEFAULT_WORKING_DAYS: WorkingDays = {
  monday: true, tuesday: true, wednesday: true, thursday: true, friday: true, saturday: false, sunday: false,
};

/** Every date a holiday falls on within [from, to], repeating recurring ones yearly. */
export function expandHolidays(rows: { date: string; is_recurring?: boolean }[], from: string, to: string): Set<string> {
  const dates = new Set<string>();
  for (const row of rows) {
    if (!row.is_recurring) {
      dates.add(row.date);
      continue;
    }
    const monthDay = row.date.slice(4);
    for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
      const date = `${year}${monthDay}`;
      // Strict parsing skips 29 February outside a leap year.
      if (moment.utc(date, "YYYY-MM-DD", true).isValid() && date >= from && date <= to) dates.add(date);
    }
  }
  return dates;
}

export async function loadTeamCapacityConfig(teamId: string, from: string, to: string): Promise<TeamCapacityConfig> {
  const teamResult = await db.query(
    `SELECT t.name AS team_name, o.id AS organization_id, o.hours_per_day,
            o.utilization_optimal_min_threshold_percent AS min_threshold,
            o.utilization_optimal_max_threshold_percent AS max_threshold
       FROM teams t
       JOIN organizations o ON o.id = t.organization_id
      WHERE t.id = $1`,
    [teamId]
  );
  const team = teamResult.rows[0] ?? {};

  const workingDaysResult = await db.query(
    `SELECT monday, tuesday, wednesday, thursday, friday, saturday, sunday
       FROM organization_working_days
      WHERE organization_id = $1
      LIMIT 1`,
    [team.organization_id]
  );

  // Dates are read as text so the server's timezone can never move them.
  const holidaysResult = await db.query(
    `WITH settings AS (
        SELECT country_code, state_code
          FROM organization_holiday_settings
         WHERE organization_id = $1 AND auto_sync_holidays IS TRUE AND country_code IS NOT NULL
     ),
     holidays AS (
        SELECT date, is_recurring FROM organization_holidays WHERE organization_id = $1
        UNION ALL
        SELECT ch.date, ch.is_recurring FROM country_holidays ch
          JOIN settings s ON s.country_code = ch.country_code
        UNION ALL
        SELECT sh.date, sh.is_recurring FROM state_holidays sh
          JOIN settings s ON s.country_code = sh.country_code AND s.state_code = sh.state_code
     )
     SELECT TO_CHAR(date, 'YYYY-MM-DD') AS date, is_recurring
       FROM holidays
      WHERE is_recurring IS TRUE OR (date >= $2::date AND date <= $3::date)`,
    [team.organization_id, from, to]
  );

  return {
    teamName: team.team_name || "",
    workingDays: workingDaysResult.rows[0] || DEFAULT_WORKING_DAYS,
    hoursPerDay: Number(team.hours_per_day || 8),
    holidays: expandHolidays(holidaysResult.rows, from, to),
    thresholds: {
      min: Number(team.min_threshold ?? DEFAULT_UTILIZATION_THRESHOLDS.min),
      max: Number(team.max_threshold ?? DEFAULT_UTILIZATION_THRESHOLDS.max),
    },
  };
}

export async function loadTimeOff(teamMemberIds: string[], from: string, to: string): Promise<Map<string, TimeOffEntry[]>> {
  const entries = new Map<string, TimeOffEntry[]>();
  if (!teamMemberIds.length) return entries;
  const result = await db.query(
    `SELECT team_member_id, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
            TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date, is_full_day, hours_off
       FROM member_time_off
      WHERE team_member_id = ANY($1::uuid[])
        AND status = 'approved'
        AND start_date::date <= $3::date
        AND end_date::date >= $2::date`,
    [teamMemberIds, from, to]
  );
  for (const row of result.rows) {
    const list = entries.get(row.team_member_id) ?? [];
    list.push({
      start: row.start_date,
      end: row.end_date,
      isFullDay: row.is_full_day !== false,
      hoursOff: Number(row.hours_off || 0),
    });
    entries.set(row.team_member_id, list);
  }
  return entries;
}

export interface CapacityCount {
  scheduledWorkingDays: number;
  holidayWorkingDays: number;
  workingDays: number;
  /** Working days × hours per day, before time off. */
  baseHours: number;
  /** Expected hours after holidays and time off. */
  hours: number;
}

/**
 * Expected hours of one member between two calendar dates (inclusive).
 * Time off only reduces days that are otherwise working days.
 */
export function countCapacity(
  config: TeamCapacityConfig,
  timeOff: TimeOffEntry[],
  from: string,
  to: string | null
): CapacityCount {
  const count = { scheduledWorkingDays: 0, holidayWorkingDays: 0, workingDays: 0, baseHours: 0, hours: 0 };
  if (!to) return count;

  const last: Moment = moment.utc(to);
  for (const day = moment.utc(from); day.isSameOrBefore(last, "day"); day.add(1, "day")) {
    if (!config.workingDays[ISO_WEEKDAYS[day.isoWeekday() - 1]]) continue;
    count.scheduledWorkingDays++;
    const date = day.format("YYYY-MM-DD");
    if (config.holidays.has(date)) {
      count.holidayWorkingDays++;
      continue;
    }
    count.workingDays++;
    count.baseHours += config.hoursPerDay;

    let off = 0;
    for (const entry of timeOff) {
      if (date < entry.start || date > entry.end) continue;
      off += entry.isFullDay ? config.hoursPerDay : entry.hoursOff;
    }
    count.hours += Math.max(config.hoursPerDay - off, 0);
  }
  return count;
}
