/**
 * "What changed since you last viewed this report" is answered by comparing with
 * the database snapshot that view was read from: a change counts exactly when the
 * snapshot could not see it, however long the writing transaction stayed open.
 */

const SNAPSHOT_RE = /^(\d{1,19}):(\d{1,19}):((?:\d{1,19}(?:,\d{1,19})*)?)$/;
const MAX_SNAPSHOT_LENGTH = 10000;

/** A snapshot previously handed to the client, or null when it is not a well-formed one. */
export function parseSnapshot(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_SNAPSHOT_LENGTH) return null;
  const match = SNAPSHOT_RE.exec(value);
  if (!match) return null;
  const xmin = BigInt(match[1]);
  const xmax = BigInt(match[2]);
  if (xmin <= BigInt(0) || xmin > xmax) return null;
  // PostgreSQL rejects an in-progress list that is out of order or out of bounds.
  let previous = xmin - BigInt(1);
  for (const item of match[3] ? match[3].split(",") : []) {
    const xid = BigInt(item);
    if (xid <= previous || xid >= xmax) return null;
    previous = xid;
  }
  return value;
}

/** An entry in `alias` written after the snapshot in `since` (a placeholder). */
export const changedSince = (alias: string, since: string): string =>
  `${alias}.changed_xid IS NOT NULL AND NOT pg_visible_in_snapshot(${alias}.changed_xid, ${since}::pg_snapshot)`;

const unseen = (alias: string, since: string): string =>
  `NOT pg_visible_in_snapshot(${alias}.removed_xid, ${since}::pg_snapshot)`;

/**
 * A removal in `alias` of an entry as the snapshot in `since` saw it. Only the first removal the
 * snapshot missed holds that position; later ones are places the entry has been in between.
 */
export const removedSince = (alias: string, since: string): string =>
  `(${alias}.inserted_xid IS NULL OR pg_visible_in_snapshot(${alias}.inserted_xid, ${since}::pg_snapshot))`
  + ` AND ${unseen(alias, since)}`
  + ` AND NOT EXISTS (SELECT 1 FROM task_work_log_removals earlier`
  + ` WHERE earlier.log_id = ${alias}.log_id AND earlier.id < ${alias}.id AND ${unseen("earlier", since)})`;
