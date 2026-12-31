import { PublicApiError } from "./errors";

export interface ICursorPayload {
  /** Sort field binding so a cursor from one sort order cannot be replayed against another. */
  s: string;
  /** Timestamp of the last row on the previous page: UTC with all six PostgreSQL fraction digits. */
  t: string;
  /** Tie-breaker UUID of the last row on the previous page. */
  id: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/**
 * SQL that selects a sort column as cursor text. A JS Date only keeps milliseconds, so a cursor
 * built from one would skip or repeat rows that share a timestamp (bulk imports, templates).
 * `column` must be a trusted identifier, never request input.
 */
export const cursorTimestampSql = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const isCursorTimestamp = (value: string): boolean => {
  // PostgreSQL has no year 0.
  if (!CURSOR_TIMESTAMP_RE.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value);
  // The round trip rejects dates that do not exist, such as 30 February.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
};

export const encodeCursor = (sortKey: string, timestamp: string, id: string): string => {
  const payload: ICursorPayload = { s: sortKey, t: timestamp, id };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
};

export const decodeCursor = (cursor: string | undefined, expectedSortKey: string): ICursorPayload | null => {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as Partial<ICursorPayload>;
    if (
      !parsed ||
      typeof parsed.s !== "string" ||
      typeof parsed.t !== "string" ||
      typeof parsed.id !== "string" ||
      parsed.s !== expectedSortKey ||
      !UUID_RE.test(parsed.id) ||
      !isCursorTimestamp(parsed.t)
    ) {
      throw new PublicApiError(400, "invalid_request", "Invalid cursor.");
    }
    return {
      s: parsed.s,
      t: parsed.t,
      id: parsed.id,
    };
  } catch (error) {
    if (error instanceof PublicApiError) throw error;
    throw new PublicApiError(400, "invalid_request", "Invalid cursor.");
  }
};

export const toIsoUtc = (value: Date | string | null | undefined): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

export const toDateOnly = (value: Date | string | null | undefined): string | null => {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};
