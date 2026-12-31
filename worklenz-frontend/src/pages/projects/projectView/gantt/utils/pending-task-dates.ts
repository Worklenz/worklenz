// Tracks roadmap date edits that the user has made locally but the server has not yet
// confirmed. Server data written into the roadmap cache runs through
// `applyPendingDateOverrides`, so an older response arriving late can never move a bar that
// was just dropped. Saves are also queued here, so they outlive the Roadmap tab that made them.
//
// Dates are plain 'yyyy-mm-dd' strings, the same shape the roadmap cache holds.

export type DateValue = string | null;

interface PendingEntry {
  /** Latest local write; older writes are ignored in its favour. */
  version: number;
  start: DateValue;
  end: DateValue;
  /** Last server-confirmed dates, used to roll back if the latest write fails. */
  baselineStart: DateValue;
  baselineEnd: DateValue;
  /** True once the server has accepted any write of this entry. */
  confirmed: boolean;
  inFlight: number;
  /**
   * Set when the last write finished. Requests started before this stamp may carry older dates,
   * whichever grouping they are for; requests started after it are trusted.
   */
  settledStamp: number | null;
  settledAt: number | null;
}

// Safety net so an entry never lives for ever. Only responses to requests older than the save
// are still overridden by then, and none should be left.
const SETTLED_TTL_MS = 60000;

const entries = new Map<string, PendingEntry>();
const versions = new Map<string, number>();
const queues = new Map<string, Promise<unknown>>();
let stamp = 0;

/** Orders server requests against finished saves. Take one when a request starts. */
export const nextRequestStamp = (): number => ++stamp;

/**
 * Sends a task's saves one after another, so the last drag wins on the server too. The queue
 * lives outside React: every Roadmap tab shares it, and switching tabs cannot bypass it.
 */
export const queueDateWrite = (taskId: string, run: () => Promise<void>): Promise<void> => {
  const queued = (queues.get(taskId) ?? Promise.resolve()).catch(() => undefined).then(run);
  queues.set(taskId, queued);
  const forget = () => {
    if (queues.get(taskId) === queued) queues.delete(taskId);
  };
  queued.then(forget, forget);
  return queued;
};

const isExpired = (entry: PendingEntry) =>
  entry.inFlight === 0 && entry.settledAt !== null && Date.now() - entry.settledAt > SETTLED_TTL_MS;

const settle = (entry: PendingEntry) => {
  entry.settledStamp = nextRequestStamp();
  entry.settledAt = Date.now();
};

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
    confirmed: existing?.confirmed ?? false,
    inFlight: (existing?.inFlight ?? 0) + 1,
    settledStamp: null,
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
    // Writes are serialised, so each success is what the server holds now.
    entry.baselineStart = start;
    entry.baselineEnd = end;
    entry.confirmed = true;
    if (isLatest) settle(entry);
    return null;
  }

  if (!isLatest) return null;
  const rollback = { start: entry.baselineStart, end: entry.baselineEnd };
  if (entry.confirmed) {
    // An earlier write landed: keep older responses from undoing it.
    entry.start = rollback.start;
    entry.end = rollback.end;
    settle(entry);
  } else {
    entries.delete(taskId);
  }
  return rollback;
};

/** True while a save for this task is on the wire. */
export const isDateSaveInFlight = (taskId: string): boolean =>
  (entries.get(taskId)?.inFlight ?? 0) > 0;

interface DatedTask {
  id: string;
  start_date: DateValue;
  end_date: DateValue;
  subtasks?: Array<{ id: string; start_date: DateValue; end_date: DateValue }>;
}

const overrideOne = <T extends { id: string; start_date: DateValue; end_date: DateValue }>(
  item: T,
  requestStamp: number
): T => {
  const entry = entries.get(item.id);
  if (!entry) return item;
  if (isExpired(entry)) {
    entries.delete(item.id);
    return item;
  }
  // Asked after the save finished, so this response already reflects it (or something newer).
  if (entry.settledStamp !== null && requestStamp > entry.settledStamp) return item;
  return { ...item, start_date: entry.start, end_date: entry.end };
};

/**
 * Re-applies unconfirmed local dates on top of fetched server data. `requestStamp` is the
 * stamp taken when the request for that data started.
 */
export const applyPendingDateOverrides = <T extends DatedTask>(
  tasks: T[],
  requestStamp = 0
): T[] => {
  if (entries.size === 0) return tasks;
  return tasks.map(task => {
    const next = overrideOne(task, requestStamp);
    if (!task.subtasks?.length) return next;
    const subtasks = task.subtasks.map(sub => overrideOne(sub, requestStamp));
    return subtasks.some((s, i) => s !== task.subtasks![i]) ? { ...next, subtasks } : next;
  });
};

export const resetPendingTaskDates = () => {
  entries.clear();
  versions.clear();
  queues.clear();
};
