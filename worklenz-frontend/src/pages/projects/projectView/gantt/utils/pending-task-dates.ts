// Tracks roadmap date edits that the user has made locally but the server has not yet
// confirmed. Anything that writes server data into the roadmap cache (refetch, poll,
// socket echo) runs through `applyPendingDateOverrides` / `isDateWritePending`, so an
// older response arriving late can never move a bar that was just dropped.
//
// Dates are plain 'yyyy-mm-dd' strings, the same shape the roadmap cache holds.

export type DateValue = string | null;

interface PendingEntry {
  /** Latest local write; older responses are ignored in its favour. */
  version: number;
  start: DateValue;
  end: DateValue;
  /** Last server-confirmed dates, used to roll back if the latest write fails. */
  baselineStart: DateValue;
  baselineEnd: DateValue;
  inFlight: number;
  /** Set when the latest write succeeded; the override lasts until the server echoes it back. */
  settledAt: number | null;
}

// Safety net so an override can never outlive its usefulness (e.g. someone else edits
// the same task right after us and the server never echoes our exact dates).
const SETTLED_TTL_MS = 15000;

const entries = new Map<string, PendingEntry>();
const versions = new Map<string, number>();

const day = (value: DateValue | undefined): DateValue => (value ? value.slice(0, 10) : null);

const isExpired = (entry: PendingEntry) =>
  entry.inFlight === 0 && entry.settledAt !== null && Date.now() - entry.settledAt > SETTLED_TTL_MS;

export const beginDateWrite = (
  taskId: string,
  start: DateValue,
  end: DateValue,
  current: { start: DateValue; end: DateValue }
): number => {
  const version = (versions.get(taskId) ?? 0) + 1;
  versions.set(taskId, version);
  const existing = entries.get(taskId);
  entries.set(taskId, {
    version,
    start,
    end,
    baselineStart: existing ? existing.baselineStart : current.start,
    baselineEnd: existing ? existing.baselineEnd : current.end,
    inFlight: (existing?.inFlight ?? 0) + 1,
    settledAt: null,
  });
  return version;
};

/**
 * Records the outcome of a write. Returns the dates to roll the cache back to, or null
 * when nothing should be rolled back (success, or a superseded write failed).
 */
export const completeDateWrite = (
  taskId: string,
  version: number,
  ok: boolean,
  start: DateValue,
  end: DateValue
): { start: DateValue; end: DateValue } | null => {
  const entry = entries.get(taskId);
  if (!entry) return null;
  entry.inFlight = Math.max(0, entry.inFlight - 1);
  const isLatest = version === entry.version;

  if (ok) {
    if (isLatest) {
      entry.settledAt = Date.now();
    } else {
      entry.baselineStart = start;
      entry.baselineEnd = end;
    }
    return null;
  }

  if (!isLatest) return null;
  const rollback = { start: entry.baselineStart, end: entry.baselineEnd };
  entries.delete(taskId);
  return rollback;
};

/** True while a save for this task is on the wire. */
export const isDateSaveInFlight = (taskId: string): boolean =>
  (entries.get(taskId)?.inFlight ?? 0) > 0;

/** True while server data for this task should not be trusted over our local dates. */
export const isDateWritePending = (taskId: string): boolean => {
  const entry = entries.get(taskId);
  if (!entry) return false;
  if (isExpired(entry)) {
    entries.delete(taskId);
    return false;
  }
  return true;
};

export const hasPendingDateWrites = (): boolean => entries.size > 0;

interface DatedTask {
  id: string;
  start_date: DateValue;
  end_date: DateValue;
  subtasks?: Array<{ id: string; start_date: DateValue; end_date: DateValue }>;
}

const overrideOne = <T extends { id: string; start_date: DateValue; end_date: DateValue }>(
  item: T
): T => {
  const entry = entries.get(item.id);
  if (!entry) return item;
  if (isExpired(entry)) {
    entries.delete(item.id);
    return item;
  }
  const settled = entry.inFlight === 0;
  if (settled && day(item.start_date) === day(entry.start) && day(item.end_date) === day(entry.end)) {
    // The server has caught up with us: stop overriding.
    entries.delete(item.id);
    return item;
  }
  return { ...item, start_date: entry.start, end_date: entry.end };
};

/** Re-applies unconfirmed local dates on top of freshly fetched server data. */
export const applyPendingDateOverrides = <T extends DatedTask>(tasks: T[]): T[] => {
  if (entries.size === 0) return tasks;
  return tasks.map(task => {
    const next = overrideOne(task);
    if (!task.subtasks?.length) return next;
    const subtasks = task.subtasks.map(overrideOne);
    return subtasks.some((s, i) => s !== task.subtasks![i]) ? { ...next, subtasks } : next;
  });
};

export const resetPendingTaskDates = () => {
  entries.clear();
  versions.clear();
};
