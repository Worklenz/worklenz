import moment from "moment-timezone";
import { DATE_RANGES } from "../../shared/constants";

export interface CalendarDateRange {
  from: string;
  to: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses a client-supplied date value into a strict YYYY-MM-DD calendar date
 * without shifting across server timezones. Returns null if invalid.
 */
export function parseCalendarDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (ISO_DATE_RE.test(trimmed)) {
    return moment(trimmed, "YYYY-MM-DD", true).isValid() ? trimmed : null;
  }

  // Handle JS Date.toString() ("Sun Nov 01 2026 00:00:00 GMT+0530 ...") and ISO timestamps
  // using parseZone so the client's offset is preserved even when server TZ=UTC.
  const parsed = moment.parseZone(trimmed);
  if (!parsed.isValid()) return null;

  const formatted = parsed.format("YYYY-MM-DD");
  return ISO_DATE_RE.test(formatted) ? formatted : null;
}

/**
 * Resolves either an explicit [from, to] date range or a preset key into
 * calendar dates in the viewer's timezone.
 */
export function resolveReportingDateRange(
  key: string,
  dateRange: unknown,
  timezone = "UTC"
): CalendarDateRange | null {
  if (Array.isArray(dateRange) && dateRange.length === 2) {
    const from = parseCalendarDate(dateRange[0]);
    const to = parseCalendarDate(dateRange[1]);
    if (from && to) {
      return { from, to };
    }
    return null;
  }

  const tz = timezone && moment.tz.zone(timezone) ? timezone : "UTC";
  const now = moment.tz(tz);

  switch (key) {
    case "TODAY": {
      const today = now.format("YYYY-MM-DD");
      return { from: today, to: today };
    }
    case DATE_RANGES.YESTERDAY: {
      const yesterday = now.clone().subtract(1, "day").format("YYYY-MM-DD");
      return { from: yesterday, to: yesterday };
    }
    case DATE_RANGES.LAST_WEEK: {
      const from = now.clone().subtract(7, "days").format("YYYY-MM-DD");
      const to = now.clone().subtract(1, "day").format("YYYY-MM-DD");
      return { from, to };
    }
    case DATE_RANGES.LAST_MONTH: {
      const from = now.clone().subtract(30, "days").format("YYYY-MM-DD");
      const to = now.clone().subtract(1, "day").format("YYYY-MM-DD");
      return { from, to };
    }
    case "PREV_MONTH": {
      const prev = now.clone().subtract(1, "month");
      return {
        from: prev.clone().startOf("month").format("YYYY-MM-DD"),
        to: prev.clone().endOf("month").format("YYYY-MM-DD"),
      };
    }
    case "THIS_MONTH": {
      return {
        from: now.clone().startOf("month").format("YYYY-MM-DD"),
        to: now.clone().endOf("month").format("YYYY-MM-DD"),
      };
    }
    case DATE_RANGES.LAST_QUARTER: {
      const from = now.clone().subtract(3, "months").format("YYYY-MM-DD");
      const to = now.format("YYYY-MM-DD");
      return { from, to };
    }
    case DATE_RANGES.ALL_TIME:
    default:
      return null;
  }
}

const reportingTimezone = (timezone: string) => timezone && moment.tz.zone(timezone) ? timezone : "UTC";

/** Today as the viewer's calendar shows it. */
export function reportingToday(timezone = "UTC"): string {
  return moment.tz(reportingTimezone(timezone)).format("YYYY-MM-DD");
}

/**
 * The bounds of a period as of now, to hand to both a query and its export heading so that
 * midnight cannot pass between them. All time has none, so the input is returned.
 */
export function pinReportingPeriod(key: string, dateRange: string[], timezone = "UTC"): string[] {
  const period = resolveReportingDateRange(key, dateRange, timezone);
  return period ? [period.from, period.to] : dateRange;
}

/** The days a report covers, for an export heading. All time has no start and runs to today. */
export function reportingPeriodLabel(key: string, dateRange: unknown, timezone = "UTC"): CalendarDateRange {
  return resolveReportingDateRange(key, dateRange, timezone) || { from: "-", to: reportingToday(timezone) };
}

/** The "Exported on" stamp of a report file. */
export function reportingExportDate(timezone = "UTC"): string {
  return moment.tz(reportingTimezone(timezone)).format("MMM-DD-YYYY");
}

/** Groups timestamped rows under the day they fall on for the viewer, oldest day first. */
export function groupByViewerDay<T extends { created_at: string | Date }>(
  rows: T[],
  timezone = "UTC"
): { log_day: string; logs: T[] }[] {
  const zone = reportingTimezone(timezone);
  const days = new Map<string, T[]>();
  for (const row of rows) {
    const day = moment(row.created_at).tz(zone).format("YYYY-MM-DD");
    const logs = days.get(day);
    if (logs) logs.push(row);
    else days.set(day, [row]);
  }
  return Array.from(days.keys()).sort().map(day => ({ log_day: day, logs: days.get(day) as T[] }));
}

/**
 * Builds a parameterized, timezone-aware half-open [from, to + 1 day) SQL filter
 * for a timestamp column.
 */
export function buildTimezoneDateRangeClause(
  columnExpr: string,
  key: string,
  dateRange: unknown,
  timezone = "UTC",
  paramOffset = 1
): { clause: string; params: string[] } {
  const resolved = resolveReportingDateRange(key, dateRange, timezone);
  if (!resolved) {
    return { clause: "", params: [] };
  }

  const tz = timezone && moment.tz.zone(timezone) ? timezone : "UTC";
  return {
    clause:
      `AND ${columnExpr} >= ($${paramOffset}::date)::timestamp AT TIME ZONE $${paramOffset + 2}::text` +
      ` AND ${columnExpr} < (($${paramOffset + 1}::date + 1)::timestamp AT TIME ZONE $${paramOffset + 2}::text)`,
    params: [resolved.from, resolved.to, tz],
  };
}

/**
 * Validates reporting request shape at the API edge so malformed date ranges
 * or filter arrays fail loudly with 400 instead of returning wrong numbers.
 */
export function validateReportingRequestShape(payload: Record<string, unknown> | undefined): string | null {
  if (!payload || typeof payload !== "object") return null;

  for (const arrayField of ["teams", "projects", "categories", "members", "utilization"]) {
    const val = payload[arrayField];
    if (val !== undefined && !Array.isArray(val)) {
      return `Invalid ${arrayField}: expected an array`;
    }
  }

  const dateRange = payload.date_range;
  if (dateRange !== undefined && dateRange !== null) {
    if (!Array.isArray(dateRange) || (dateRange.length !== 0 && dateRange.length !== 2)) {
      return "Invalid date_range: expected a 2-element [from, to] array";
    }
    if (dateRange.length === 2) {
      const from = parseCalendarDate(dateRange[0]);
      const to = parseCalendarDate(dateRange[1]);
      if (!from || !to) {
        return "Invalid date_range: expected valid calendar dates";
      }
      if (from > to) {
        return "Invalid date_range: start date must be on or before end date";
      }
    }
  }

  return null;
}

/**
 * Why a `date_range` taken from a query string cannot be used, or null. Nothing selected,
 * including an empty value, falls back to the preset.
 */
export function explicitRangeError(range: unknown): string | null {
  if (range === undefined || range === null || range === "") return null;
  if (Array.isArray(range) && range.length === 1 && range[0] === "") return null;
  return validateReportingRequestShape({ date_range: range });
}

/**
 * Reads `date_range` from a query string: comma-joined, or repeated and so already a list.
 * Anything else that was sent is reported rather than dropped for the preset.
 */
export function readQueryDateRange(value: unknown): { dateRange: string[]; error: string | null } {
  const range = typeof value === "string" ? value.split(",") : value ?? [];
  const error = explicitRangeError(range);
  return { dateRange: error ? [] : range as string[], error };
}
