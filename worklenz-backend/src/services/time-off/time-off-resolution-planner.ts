import {
  DayString,
  TaskHoursInput,
  WorkingCalendar,
  roundHours,
  taskHoursByDay,
  taskHoursForMemberOnDay,
  taskWorkingDays,
} from "../../shared/task-hours";

/**
 * Which tasks a leave affects and what the approver can do about each (plan section 5).
 *
 * Pure: everything it needs is passed in (loaded by `time-off-resolution.service`), so the rules
 * are testable without a database and the approve step can run the very same code again inside its
 * transaction.
 */

export type ResolutionAction = "keep" | "unassign" | "redistribute" | "cover_by_coassignee" | "reassign";

export interface PlannerLeave {
  memberId: string;
  isFullDay: boolean;
  hoursOff: number | null;
}

export interface PlannerTask {
  taskId: string;
  name: string;
  projectId: string;
  projectName: string | null;
  projectColor: string | null;
  parentTaskId: string | null;
  parentTaskName: string | null;
  startDate: DayString | null;
  endDate: DayString | null;
  totalMinutes: number;
  isRecurring: boolean;
  hasLoggedTime: boolean;
  /** The task as it is split today, WITHOUT the adjustments of the leave being resolved. */
  hoursInput: TaskHoursInput;
  /** The leave's current resolution of this task, if it has one. */
  existing: { action: ResolutionAction; toMemberId: string | null; active: boolean } | null;
}

export interface PlannerMemberInfo {
  name: string;
  avatarUrl: string | null;
}

export interface DayCapacity {
  /** Hours the member can work that day: holidays and approved leave already taken off. */
  working: number;
  /** An approved full-day leave covers the day. */
  fullDayOff: boolean;
}

export interface PlannerInput {
  leave: PlannerLeave;
  /** First day that can still be changed. Earlier days are never redistributed into or reassigned. */
  today: DayString;
  calendar: WorkingCalendar;
  /** Every working, non-holiday day of the leave (past days included). */
  leaveDays: DayString[];
  tasks: PlannerTask[];
  /** `capacity[memberId][day]`. Needs the leave member over the tasks' range and the others over the leave days. */
  capacity: Record<string, Record<DayString, DayCapacity>>;
  /** Hours already scheduled per member and day, from the shared task-hours util. */
  scheduled: Record<string, Record<DayString, number>>;
  /** Hours the leave member works on a leave day if the leave were not there. */
  baseCapacity: Record<DayString, number>;
  /** Project members that can receive a task, per project (leave member and guests already removed). */
  projectPool: Record<string, string[]>;
  members: Record<string, PlannerMemberInfo>;
  /**
   * This leave's decisions that already stand, as the hours input of their task WITH them applied.
   * Their hours are taken when another task is planned. Absent before approval.
   */
  standing?: Record<string, TaskHoursInput>;
}

export interface AffectedDay {
  date: DayString;
  needed_hours: number;
  co_assignees: Array<{ member_id: string; name: string; free_hours: number }>;
  coverable: boolean;
}

export interface FreeMember {
  member_id: string;
  name: string;
  avatar_url: string | null;
  min_free_hours: number;
  free_by_day: Record<DayString, number>;
  enough: boolean;
}

export interface RedistributePreview {
  available: boolean;
  fits: boolean;
  per_day: Array<{
    date: DayString;
    current_hours: number;
    added_hours: number;
    resulting_hours: number;
    capacity: number;
    over: boolean;
  }>;
}

export interface AffectedTask {
  task_id: string;
  name: string;
  project_id: string;
  project_name: string | null;
  project_color: string | null;
  parent_task_id: string | null;
  parent_task_name: string | null;
  start_date: DayString | null;
  end_date: DayString | null;
  total_minutes: number;
  is_recurring: boolean;
  has_logged_time: boolean;
  assignee_ids: string[];
  days: AffectedDay[];
  total_needed_hours: number;
  redistribute: RedistributePreview | null;
  free_members: FreeMember[];
  suggested: { action: ResolutionAction; to_member_id?: string };
  disabled_actions: Array<{ action: ResolutionAction; reason: string }>;
  /** The leave's current resolution. A task that was already reassigned cannot be resolved again. */
  existing_resolution: { action: ResolutionAction; to_member_id: string | null } | null;
  locked: boolean;
}

export interface AffectedTasksResult {
  leave_days: DayString[];
  tasks: AffectedTask[];
  summary: { tasks_count: number; total_needed_hours: number };
}

const EPSILON = 1e-9;

/** The days of `days` that fall inside the task's own date range. */
const within = (days: DayString[], start: DayString, end: DayString) => days.filter(day => day >= start && day <= end);

export function computeAffectedTasks(input: PlannerInput): AffectedTasksResult {
  const { leave, today, calendar } = input;
  const memberId = leave.memberId;
  const liveLeaveDays = input.leaveDays.filter(day => day >= today);
  const allLeaveDays = new Set(input.leaveDays);
  const nameOf = (id: string) => input.members[id]?.name ?? "";

  const tasks: AffectedTask[] = [];

  for (const task of input.tasks) {
    // A task's own standing decision is what is being decided again, so only the others count.
    const taken = standingDelta(input, task.taskId);
    const scheduledOn = (id: string, day: DayString) => (input.scheduled[id]?.[day] ?? 0) + (taken.get(`${id}|${day}`) ?? 0);
    const freeOn = (id: string, day: DayString) =>
      Math.max(0, (input.capacity[id]?.[day]?.working ?? 0) - scheduledOn(id, day));

    const start = task.startDate ?? task.endDate;
    const end = task.endDate ?? task.startDate;
    if (!start || !end) continue;

    const taskLeaveDays = within(liveLeaveDays, start, end);
    if (!taskLeaveDays.length) continue;

    const assigneeIds = task.hoursInput.assigneeIds;
    const coAssigneeIds = assigneeIds.filter(id => id !== memberId);
    const memberHoursByDay = taskHoursByDay(task.hoursInput, memberId, start, end, calendar);
    const share = (day: DayString) => memberHoursByDay[day] ?? 0;
    const neededOn = (day: DayString) => {
      const taskShare = share(day);
      if (leave.isFullDay) return taskShare;
      const off = Math.min(leave.hoursOff ?? 0, input.baseCapacity[day] ?? 0);
      return Math.min(taskShare, off);
    };

    const days: AffectedDay[] = taskLeaveDays.map(date => {
      const needed = neededOn(date);
      const coAssignees = coAssigneeIds.map(id => ({
        member_id: id,
        name: nameOf(id),
        free_hours: roundHours(freeOn(id, date)),
      }));
      const freeSum = coAssigneeIds.reduce((sum, id) => sum + freeOn(id, date), 0);
      return {
        date,
        needed_hours: roundHours(needed),
        co_assignees: coAssignees,
        coverable: needed <= EPSILON || freeSum + EPSILON >= needed,
      };
    });
    const totalNeeded = taskLeaveDays.reduce((sum, day) => sum + neededOn(day), 0);

    // People who could take the task over: project members who are not already on it and are not
    // off for a whole day inside the task's leave days.
    const freeMembers: FreeMember[] = (input.projectPool[task.projectId] ?? [])
      .filter(id => id !== memberId && !assigneeIds.includes(id))
      .filter(id => !taskLeaveDays.some(day => input.capacity[id]?.[day]?.fullDayOff))
      .map(id => {
        const freeByDay: Record<DayString, number> = {};
        for (const day of taskLeaveDays) freeByDay[day] = roundHours(freeOn(id, day));
        const minFree = Math.min(...taskLeaveDays.map(day => freeOn(id, day)));
        return {
          member_id: id,
          name: nameOf(id),
          avatar_url: input.members[id]?.avatarUrl ?? null,
          min_free_hours: roundHours(minFree),
          free_by_day: freeByDay,
          enough: taskLeaveDays.every(day => freeOn(id, day) + EPSILON >= neededOn(day)),
        };
      })
      .sort((a, b) => b.min_free_hours - a.min_free_hours || a.name.localeCompare(b.name));

    // Redistribute: the leave days' hours go onto the member's other working days of the task.
    const workingDays = taskWorkingDays(task.hoursInput, calendar);
    const otherDays = workingDays.filter(day => day >= today && !allLeaveDays.has(day));
    let redistribute: RedistributePreview | null = null;
    if (workingDays.length > 1) {
      const perDayAdd = otherDays.length ? totalNeeded / otherDays.length : 0;
      const perDay = otherDays.map(date => {
        const current = scheduledOn(memberId, date);
        const capacity = input.capacity[memberId]?.[date]?.working ?? 0;
        return {
          date,
          current_hours: roundHours(current),
          added_hours: roundHours(perDayAdd),
          resulting_hours: roundHours(current + perDayAdd),
          capacity: roundHours(capacity),
          over: current + perDayAdd > capacity + EPSILON,
        };
      });
      redistribute = {
        available: otherDays.length > 0 && totalNeeded > EPSILON,
        fits: perDay.every(day => !day.over),
        per_day: perDay,
      };
    }

    // Why an action cannot be used, shown next to the disabled option.
    const disabled: AffectedTask["disabled_actions"] = [];
    const firstUncoverable = days.find(day => !day.coverable);
    const coverFits = totalNeeded > EPSILON && !firstUncoverable;
    if (totalNeeded <= EPSILON) {
      disabled.push({ action: "cover_by_coassignee", reason: "The task has no estimated hours to cover" });
      disabled.push({ action: "redistribute", reason: "The task has no estimated hours to move" });
    } else {
      if (!coAssigneeIds.length) {
        disabled.push({ action: "cover_by_coassignee", reason: "There is no other assignee on this task" });
      } else if (firstUncoverable) {
        disabled.push({
          action: "cover_by_coassignee",
          reason: `The other assignees do not have enough free time on ${firstUncoverable.date}`,
        });
      }
      if (!redistribute) {
        disabled.push({ action: "redistribute", reason: "The task has only one working day" });
      } else if (!otherDays.length) {
        disabled.push({ action: "redistribute", reason: "Every working day of the task is a leave day" });
      }
    }
    if (!freeMembers.length) {
      disabled.push({ action: "reassign", reason: "No project member is available to take this task" });
    }

    // The fixed order (Q5): Cover, Redistribute, a free member, Unassign, Keep.
    let suggested: AffectedTask["suggested"] = { action: "keep" };
    if (totalNeeded <= EPSILON) {
      // Nothing to move: do not change who is on the task by default.
      suggested = { action: "keep" };
    } else if (coverFits) {
      suggested = { action: "cover_by_coassignee" };
    } else if (redistribute?.available && redistribute.fits) {
      suggested = { action: "redistribute" };
    } else if (freeMembers[0]?.enough) {
      suggested = { action: "reassign", to_member_id: freeMembers[0].member_id };
    } else if (assigneeIds.length > 1) {
      suggested = { action: "unassign" };
    }

    tasks.push({
      task_id: task.taskId,
      name: task.name,
      project_id: task.projectId,
      project_name: task.projectName,
      project_color: task.projectColor,
      parent_task_id: task.parentTaskId,
      parent_task_name: task.parentTaskName,
      start_date: task.startDate,
      end_date: task.endDate,
      total_minutes: task.totalMinutes,
      is_recurring: task.isRecurring,
      has_logged_time: task.hasLoggedTime,
      assignee_ids: assigneeIds,
      days,
      total_needed_hours: roundHours(totalNeeded),
      redistribute,
      free_members: freeMembers,
      suggested,
      disabled_actions: disabled,
      existing_resolution: task.existing
        ? { action: task.existing.action, to_member_id: task.existing.toMemberId }
        : null,
      locked: task.existing?.action === "reassign" || task.existing?.action === "unassign",
    });
  }

  return {
    leave_days: input.leaveDays,
    tasks,
    summary: {
      tasks_count: tasks.length,
      total_needed_hours: roundHours(tasks.reduce((sum, task) => sum + task.total_needed_hours, 0)),
    },
  };
}

/** Hours the standing decisions of the other tasks add to (or take from) `member|day`. */
function standingDelta(input: PlannerInput, exceptTaskId: string): Map<string, number> {
  const delta = new Map<string, number>();
  for (const task of input.tasks) {
    const after = input.standing?.[task.taskId];
    if (!after || task.taskId === exceptTaskId) continue;
    const members = new Set([...task.hoursInput.assigneeIds, ...after.assigneeIds]);
    for (const date of taskWorkingDays(task.hoursInput, input.calendar)) {
      for (const id of members) {
        const change =
          taskHoursForMemberOnDay(after, id, date, input.calendar) -
          taskHoursForMemberOnDay(task.hoursInput, id, date, input.calendar);
        if (change) delta.set(`${id}|${date}`, (delta.get(`${id}|${date}`) ?? 0) + change);
      }
    }
  }
  return delta;
}

/** The task's hours input as it will be once `built` is stored and its assignee changes are made. */
function withResolution(task: TaskHoursInput, leaveMemberId: string, built: BuiltResolution): TaskHoursInput {
  let assigneeIds = task.assigneeIds;
  if (built.toMemberId) assigneeIds = [...assigneeIds, built.toMemberId];
  if (built.action === "unassign" || built.removeLeaveMember) assigneeIds = assigneeIds.filter(id => id !== leaveMemberId);

  const leaveDayOnly = task.leaveDayOnlyAssigneeIds ?? [];
  return {
    ...task,
    assigneeIds,
    leaveDayOnlyAssigneeIds:
      built.toMemberScope === "leave_days" && built.toMemberId ? [...leaveDayOnly, built.toMemberId] : leaveDayOnly,
    adjustments: [
      ...(task.adjustments ?? []),
      {
        memberId: leaveMemberId,
        dayAllocations: built.dayAllocations.map(day => ({
          date: day.date,
          fromHours: day.from_hours,
          to: day.to?.map(to => ({ memberId: to.member_id, hours: to.hours })),
          spread: day.spread,
        })),
      },
    ],
  };
}

/** Moves that happen regardless come first, so cover (which must fit) is checked against all of them. */
const PLAN_ORDER: ResolutionAction[] = ["unassign", "reassign", "redistribute", "cover_by_coassignee", "keep"];

export interface PlannedResolution {
  /** The task's figures with the earlier choices of this plan already taken. */
  task: AffectedTask;
  built: BuiltResolution;
}

/**
 * Plans all the choices together: hours one choice gives a person are no longer free for the next.
 * Throws like `buildResolution`. Every `taskId` must be one of `input.tasks` that is still affected.
 */
export function planResolutions(
  input: PlannerInput,
  choices: Array<{ taskId: string; action: ResolutionAction; toMemberId?: string }>
): Map<string, PlannedResolution> {
  const standing = { ...input.standing };
  // Every task being decided again gives its old hours back first.
  for (const choice of choices) delete standing[choice.taskId];

  const planned = new Map<string, PlannedResolution>();
  const ordered = [...choices].sort((a, b) => PLAN_ORDER.indexOf(a.action) - PLAN_ORDER.indexOf(b.action));
  for (const choice of ordered) {
    const current = { ...input, standing };
    const task = computeAffectedTasks(current).tasks.find(candidate => candidate.task_id === choice.taskId)!;
    const built = buildResolution(task, choice, current);
    const source = input.tasks.find(candidate => candidate.taskId === choice.taskId)!;
    standing[choice.taskId] = withResolution(source.hoursInput, input.leave.memberId, built);
    planned.set(choice.taskId, { task, built });
  }
  return planned;
}

/** One entry of a stored `day_allocations` array (snake_case, as the migration documents it). */
export interface StoredDayAllocation {
  date: DayString;
  from_hours: number;
  to?: Array<{ member_id: string; hours: number }>;
  spread?: Array<{ date: DayString; hours: number }>;
}

export interface BuiltResolution {
  action: ResolutionAction;
  toMemberId: string | null;
  toMemberScope: "full" | "leave_days";
  hoursMoved: number;
  dayAllocations: StoredDayAllocation[];
  /** Reassign only: also remove the leave member from the task (the task is fully on leave days). */
  removeLeaveMember: boolean;
}

export class ResolutionConflictError extends Error {
  constructor(message: string, public readonly status: 400 | 403 | 409 = 409) {
    super(message);
    this.name = "ResolutionConflictError";
  }
}

/** Splits `amount` over `weights` in proportion, the last one taking the rounding remainder. */
const splitProportionally = (amount: number, weights: number[]): number[] => {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return weights.map(() => 0);
  let used = 0;
  return weights.map((weight, index) => {
    if (index === weights.length - 1) return Math.max(0, roundHours(amount - used));
    const part = Math.floor(((amount * weight) / total) * 100) / 100;
    used += part;
    return part;
  });
};

/**
 * Turns one chosen action into the rows to store, re-checking it against the fresh numbers.
 * Throws `ResolutionConflictError` (409) when the situation changed since the approver looked.
 */
export function buildResolution(
  task: AffectedTask,
  choice: { action: ResolutionAction; toMemberId?: string },
  input: PlannerInput
): BuiltResolution {
  const none: BuiltResolution = {
    action: choice.action,
    toMemberId: null,
    toMemberScope: "full",
    hoursMoved: 0,
    dayAllocations: [],
    removeLeaveMember: false,
  };

  switch (choice.action) {
    case "keep":
      return none;

    case "unassign":
      return none;

    case "cover_by_coassignee": {
      const failing = task.days.find(day => !day.coverable);
      if (task.total_needed_hours <= 0 || failing) {
        throw new ResolutionConflictError(
          failing
            ? `The other assignees do not have enough free time on ${failing.date} for "${task.name}", counting your other choices. Reload and choose again.`
            : `"${task.name}" has no hours to cover.`
        );
      }
      const dayAllocations = task.days
        .filter(day => day.needed_hours > 0)
        .map(day => {
          const frees = day.co_assignees.map(co => co.free_hours);
          const parts = splitProportionally(day.needed_hours, frees);
          return {
            date: day.date,
            from_hours: day.needed_hours,
            to: day.co_assignees.map((co, index) => ({ member_id: co.member_id, hours: parts[index] })),
          };
        });
      return { ...none, hoursMoved: task.total_needed_hours, dayAllocations };
    }

    case "redistribute": {
      const preview = task.redistribute;
      if (!preview || !preview.available) {
        throw new ResolutionConflictError(`"${task.name}" can no longer be redistributed. Reload and choose again.`);
      }
      const spreadDays = preview.per_day.map(day => day.date);
      const dayAllocations = task.days
        .filter(day => day.needed_hours > 0)
        .map(day => {
          const spreadHours = splitProportionally(day.needed_hours, spreadDays.map(() => 1));
          return {
            date: day.date,
            from_hours: day.needed_hours,
            spread: spreadDays.map((date, index) => ({ date, hours: spreadHours[index] })),
          };
        });
      return { ...none, hoursMoved: task.total_needed_hours, dayAllocations };
    }

    case "reassign": {
      const target = task.free_members.find(member => member.member_id === choice.toMemberId);
      if (!choice.toMemberId || !target) {
        throw new ResolutionConflictError(
          `The chosen member can no longer take "${task.name}". Reload and choose again.`
        );
      }
      // Fully on leave: the new member simply replaces the leave member (rule 1 of Q6). Otherwise the
      // new member only holds the leave days and the other days' split stays as it is (rule 2).
      const sourceTask = input.tasks.find(candidate => candidate.taskId === task.task_id)!;
      const workingDays = taskWorkingDays(sourceTask.hoursInput, input.calendar);
      // Only a full-day leave replaces the member outright, and only when every working day of the task
      // is a leave day that can still change, and the leave member does not hold an active cover
      // adjustment on this task. A partial-day leave leaves the member working part of each day, and
      // past days keep their hours with the member, so both fall back to the leave-days-only split.
      const liveLeaveDays = new Set(input.leaveDays.filter(day => day >= input.today));
      const allOnLeave =
        input.leave.isFullDay && workingDays.length > 0 && workingDays.every(day => liveLeaveDays.has(day));
      const hasActiveCover = (sourceTask.hoursInput.adjustments ?? []).some(
        adj =>
          adj.memberId === input.leave.memberId ||
          adj.dayAllocations.some(day => day.to?.some(to => to.memberId === input.leave.memberId))
      );
      if (allOnLeave && !hasActiveCover) {
        return { ...none, toMemberId: choice.toMemberId, toMemberScope: "full", hoursMoved: task.total_needed_hours, removeLeaveMember: true };
      }
      const dayAllocations = task.days
        .filter(day => day.needed_hours > 0)
        .map(day => ({
          date: day.date,
          from_hours: day.needed_hours,
          to: [{ member_id: choice.toMemberId as string, hours: day.needed_hours }],
        }));
      return {
        ...none,
        toMemberId: choice.toMemberId,
        toMemberScope: "leave_days",
        hoursMoved: task.total_needed_hours,
        dayAllocations,
      };
    }

    default:
      throw new ResolutionConflictError(`Unknown action for "${task.name}"`, 400);
  }
}
