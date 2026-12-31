/**
 * How many hours of a task fall on each day, for one member.
 *
 * The Planner Schedule and Workload views and the time-off approval flow must agree on
 * these numbers, so there is ONE definition:
 *
 *  - The estimate (`totalMinutes`) is split evenly over the task's WORKING days, i.e. the
 *    days between its start and end date that are working days and not holidays.
 *  - Each working day is then split evenly between the task's assignees.
 *  - Non-working days, holidays and days outside the range carry 0 hours.
 *
 * Approved time-off resolutions are applied on top as `adjustments` (see below). They are stored
 * as hours decided at approval time, so they are checked against the task as it is NOW:
 *
 *  - a transfer counts only while its member is still assigned and its day is still a working day;
 *  - cover needs the receiving member to still be assigned, redistribute needs the receiving day to
 *    still be a working day. Hours that have nowhere to go stay with the member on leave;
 *  - a member never gives away more than they hold, and the receivers get only what was given.
 *
 * The result does not depend on the order of the adjustments.
 *
 * KEEP IN SYNC: this file is duplicated in the frontend because the two packages share no
 * code. The copies must stay byte-identical:
 *   worklenz-backend/src/shared/task-hours.ts
 *   worklenz-frontend/src/utils/task-hours.ts
 * Both test suites run the same fixtures, and a backend test fails if the copies differ.
 * Pure TypeScript with no imports, so it runs unchanged in both places.
 */

/** A day, `YYYY-MM-DD`. Compared as text, so no time zone can move it. */
export type DayString = string;

export interface TaskHoursAdjustment {
  /** The member whose hours are reduced: the one on leave. */
  memberId: string;
  dayAllocations: Array<{
    date: DayString;
    /** Hours taken off `memberId` on `date`. */
    fromHours: number;
    /** Cover: other members who take those hours over on `date`. */
    to?: Array<{ memberId: string; hours: number }>;
    /** Redistribute: `memberId` takes the hours over on these other days. */
    spread?: Array<{ date: DayString; hours: number }>;
  }>;
}

export interface TaskHoursInput {
  taskId: string;
  startDate: DayString | null;
  endDate: DayString | null;
  /** 0 or missing: not estimated, so the task carries no hours. */
  totalMinutes: number;
  /** team_member_ids of everyone assigned. */
  assigneeIds: string[];
  /**
   * Assignees added by a partial-overlap Reassign. They are assigned but are left out of the
   * even split and hold hours only through `adjustments` on their leave days, so adding one
   * never changes what the other assignees have on other days.
   */
  leaveDayOnlyAssigneeIds?: string[];
  /** Resolutions of approved leave. Only pass the ones that are active. */
  adjustments?: TaskHoursAdjustment[];
}

export interface WorkingCalendar {
  isWorkingDay(date: DayString): boolean;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_MS = 86_400_000;
/** A longer range is bad data (or a typo in the year); treat it as having no hours instead of looping. */
const MAX_RANGE_DAYS = 3660;

const toUtc = (day: DayString): number =>
  Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

export const addDays = (day: DayString, count: number): DayString =>
  new Date(toUtc(day) + count * DAY_MS).toISOString().slice(0, 10);

/** Every day from `from` to `to`, both included. Empty when the range is backwards or absurdly long. */
export function enumerateDays(from: DayString, to: DayString): DayString[] {
  const span = Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
  if (!(span >= 0) || span >= MAX_RANGE_DAYS) return [];
  const days: DayString[] = [];
  for (let i = 0; i <= span; i++) days.push(addDays(from, i));
  return days;
}

/**
 * Org working weekdays (names like "monday", any case) minus holidays (`YYYY-MM-DD`).
 * Holidays win over working weekdays, the same rule as calculate_member_capacity_scoped.
 */
export function createWorkingCalendar(options: {
  workingDays: Iterable<string>;
  holidays?: Iterable<DayString>;
}): WorkingCalendar {
  const weekdays = new Set(Array.from(options.workingDays, name => name.toLowerCase()));
  const holidays = new Set(options.holidays ?? []);
  return {
    isWorkingDay: day => {
      if (holidays.has(day)) return false;
      return weekdays.has(WEEKDAYS[new Date(toUtc(day)).getUTCDay()]);
    },
  };
}

/** Hours are floats; round only at the edge (display or storage). */
export const roundHours = (hours: number): number => Math.round(hours * 100) / 100;

function taskRange(task: TaskHoursInput): { start: DayString; end: DayString } | null {
  const start = task.startDate ?? task.endDate;
  const end = task.endDate ?? task.startDate;
  if (!start || !end) return null;
  return { start: start.slice(0, 10), end: end.slice(0, 10) };
}

/** The task's working days: in range, a working day, not a holiday. */
export function taskWorkingDays(task: TaskHoursInput, cal: WorkingCalendar): DayString[] {
  const range = taskRange(task);
  if (!range) return [];
  return enumerateDays(range.start, range.end).filter(day => cal.isWorkingDay(day));
}

function hoursByDay(task: TaskHoursInput, memberId: string, cal: WorkingCalendar): Record<DayString, number> {
  const workingDays = taskWorkingDays(task, cal);
  const hours: Record<DayString, number> = {};
  if (!workingDays.length) return hours;

  const transfers = validTransfers(task, new Set(workingDays));
  // "Leave days only" holds while a transfer still gives the member those days. Once none does, they
  // are an ordinary assignee, so the estimate is never left with nobody.
  const receivers = new Set(transfers.flatMap(t => t.moves.filter(m => m.memberId !== t.from).map(m => m.memberId)));
  const leaveDayOnly = new Set((task.leaveDayOnlyAssigneeIds ?? []).filter(id => receivers.has(id)));
  const splitAssignees = task.assigneeIds.filter(id => !leaveDayOnly.has(id));
  const minutes = Math.max(0, Number(task.totalMinutes) || 0);

  const perDay = splitAssignees.length ? minutes / 60 / workingDays.length / splitAssignees.length : 0;
  const baseOf = (id: string) => (splitAssignees.includes(id) ? perDay : 0);
  const { given, received } = settleTransfers(transfers, baseOf);

  for (const day of workingDays) {
    const key = slot(memberId, day);
    const total = Math.max(0, baseOf(memberId) + (received.get(key) ?? 0) - (given.get(key) ?? 0));
    if (total > 0) hours[day] = total;
  }

  return hours;
}

/** One stored day allocation that still applies: what leaves `from` on `date`, and where it lands. */
interface Transfer {
  from: string;
  date: DayString;
  hours: number;
  moves: Array<{ memberId: string; date: DayString; hours: number }>;
}

const slot = (memberId: string, date: DayString) => `${memberId}|${date}`;

function validTransfers(task: TaskHoursInput, workingDays: Set<DayString>): Transfer[] {
  const assigned = new Set(task.assigneeIds);
  const transfers: Transfer[] = [];

  for (const adjustment of task.adjustments ?? []) {
    const from = adjustment.memberId;
    if (!assigned.has(from)) continue;

    for (const allocation of adjustment.dayAllocations) {
      if (!workingDays.has(allocation.date)) continue;

      const wanted = [
        ...(allocation.to ?? []).map(to => ({ memberId: to.memberId, date: allocation.date, hours: to.hours })),
        ...(allocation.spread ?? []).map(spread => ({ memberId: from, date: spread.date, hours: spread.hours })),
      ];
      const moves = wanted.filter(move => assigned.has(move.memberId) && workingDays.has(move.date));
      const stranded = wanted.reduce((sum, move) => sum + move.hours, 0) - moves.reduce((sum, move) => sum + move.hours, 0);
      const hours = Math.max(0, allocation.fromHours - stranded);
      if (hours > 0) transfers.push({ from, date: allocation.date, hours, moves });
    }
  }

  return transfers;
}

/**
 * What each member actually gives and receives per day. A member can give what they hold, including
 * what another transfer gave them, so this is repeated until the chain has passed through. Every pass
 * reads only the previous one, which is why the order of the transfers does not matter.
 */
function settleTransfers(transfers: Transfer[], baseOf: (memberId: string) => number) {
  const requested = new Map<string, number>();
  for (const t of transfers) requested.set(slot(t.from, t.date), (requested.get(slot(t.from, t.date)) ?? 0) + t.hours);

  let given = new Map<string, number>();
  let received = new Map<string, number>();
  for (let pass = 0; pass <= requested.size; pass++) {
    const nextGiven = new Map<string, number>();
    const nextReceived = new Map<string, number>();
    for (const t of transfers) {
      const key = slot(t.from, t.date);
      const total = requested.get(key)!;
      const applied = Math.min(total, baseOf(t.from) + (received.get(key) ?? 0));
      nextGiven.set(key, applied);
      for (const move of t.moves) {
        const target = slot(move.memberId, move.date);
        nextReceived.set(target, (nextReceived.get(target) ?? 0) + (move.hours * applied) / total);
      }
    }
    given = nextGiven;
    received = nextReceived;
  }

  return { given, received };
}

/** Hours of one task on one day for one member. */
export function taskHoursForMemberOnDay(
  task: TaskHoursInput,
  memberId: string,
  day: DayString,
  cal: WorkingCalendar
): number {
  return hoursByDay(task, memberId, cal)[day] ?? 0;
}

/** `{ day: hours }` for every day from `from` to `to`, 0 where the task carries nothing. */
export function taskHoursByDay(
  task: TaskHoursInput,
  memberId: string,
  from: DayString,
  to: DayString,
  cal: WorkingCalendar
): Record<DayString, number> {
  const hours = hoursByDay(task, memberId, cal);
  const result: Record<DayString, number> = {};
  for (const day of enumerateDays(from, to)) result[day] = hours[day] ?? 0;
  return result;
}

/** Hours a member has scheduled per day across many tasks: the base of "free time". */
export function scheduledHoursForMember(
  tasks: TaskHoursInput[],
  memberId: string,
  from: DayString,
  to: DayString,
  cal: WorkingCalendar
): Record<DayString, number> {
  const result: Record<DayString, number> = {};
  for (const day of enumerateDays(from, to)) result[day] = 0;
  for (const task of tasks) {
    const hours = hoursByDay(task, memberId, cal);
    for (const day of Object.keys(result)) result[day] += hours[day] ?? 0;
  }
  return result;
}
