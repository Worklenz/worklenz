import type { PoolClient } from "pg";
import { canUserEditTask } from "../../shared/assignee-task-scope";
import { expandHolidays } from "../../controllers/reporting/reporting-capacity";
import {
  DayString,
  TaskHoursAdjustment,
  TaskHoursInput,
  createWorkingCalendar,
  enumerateDays,
  scheduledHoursForMember,
  addDays,
} from "../../shared/task-hours";
import { AssigneeChangeEvent, applyTaskAssigneeChange } from "../tasks/apply-task-assignee-change";
import {
  AffectedTasksResult,
  BuiltResolution,
  DayCapacity,
  PlannerInput,
  PlannerMemberInfo,
  PlannerTask,
  ResolutionAction,
  ResolutionConflictError,
  StoredDayAllocation,
  computeAffectedTasks,
  planResolutions,
} from "./time-off-resolution-planner";

/**
 * Loads what the planner needs and applies the approver's choices (plan section 5).
 *
 * Every function takes the caller's `client`, so approve/resolve run the whole thing,
 * including re-reading the numbers, inside one transaction.
 */

export interface LeaveRecord {
  id: string;
  teamMemberId: string;
  organizationId: string;
  startDate: DayString;
  endDate: DayString;
  isFullDay: boolean;
  hoursOff: number | null;
  status: string;
  requestedBy: string | null;
  /** Changes on every edit of the leave. An approval is bound to the revision the approver reviewed. */
  revision: string;
}

export interface ResolutionChoice {
  task_id: string;
  action: ResolutionAction;
  to_member_id?: string;
}

const MAX_WINDOW_DAYS = 3600;
const DEFAULT_WORKING_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday"];
const ACTIONS: readonly ResolutionAction[] = ["keep", "unassign", "redistribute", "cover_by_coassignee", "reassign"];

export const RESOLUTION_ACTIONS = ACTIONS;

/** Rows that change hours (not just the assignee list) and so feed the shared util. */
const ADJUSTING_ACTIONS = ["cover_by_coassignee", "redistribute", "reassign"];

export async function loadLeave(client: PoolClient, id: string, forUpdate = false): Promise<LeaveRecord | null> {
  const result = await client.query(
    `SELECT l.id, l.team_member_id, l.organization_id, l.status, l.is_full_day, l.hours_off::float AS hours_off,
            l.requested_by,
            TO_CHAR(l.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS revision,
            TO_CHAR(l.start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(l.end_date, 'YYYY-MM-DD') AS end_date
     FROM member_time_off l
     WHERE l.id = $1
     ${forUpdate ? "FOR UPDATE OF l" : ""}`,
    [id]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    teamMemberId: row.team_member_id,
    organizationId: row.organization_id,
    startDate: row.start_date,
    endDate: row.end_date,
    isFullDay: row.is_full_day !== false,
    hoursOff: row.hours_off,
    status: row.status,
    requestedBy: row.requested_by ?? null,
    revision: row.revision,
  };
}

/** Today in the database's time zone, as a day. The leave dates are read the same way. */
export async function loadToday(client: PoolClient): Promise<DayString> {
  const result = await client.query(`SELECT TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') AS today`);
  return result.rows[0].today;
}

async function loadOrgCalendar(client: PoolClient, organizationId: string, from: DayString, to: DayString) {
  const workingResult = await client.query(
    `SELECT monday, tuesday, wednesday, thursday, friday, saturday, sunday
     FROM organization_working_days WHERE organization_id = $1 LIMIT 1`,
    [organizationId]
  );
  const row = workingResult.rows[0];
  const workingDays = row ? Object.keys(row).filter(day => row[day] === true) : DEFAULT_WORKING_DAYS;

  const holidayResult = await client.query(
    `SELECT TO_CHAR(date, 'YYYY-MM-DD') AS date, is_recurring
     FROM organization_holidays
     WHERE organization_id = $1 AND (is_recurring IS TRUE OR (date >= $2::date AND date <= $3::date))`,
    [organizationId, from, to]
  );
  const holidays = Array.from(expandHolidays(holidayResult.rows, from, to));
  return createWorkingCalendar({ workingDays, holidays });
}

interface CandidateRow {
  id: string;
  name: string;
  project_id: string;
  project_name: string | null;
  project_color: string | null;
  parent_task_id: string | null;
  parent_task_name: string | null;
  start_date: string | null;
  end_date: string | null;
  total_minutes: number;
  is_recurring: boolean;
  has_logged_time: boolean;
}

/** Tasks of the leave member that touch `[from, to]`: not archived, not done, inside the organization. */
async function loadCandidateTasks(
  client: PoolClient,
  leave: LeaveRecord,
  from: DayString,
  to: DayString
): Promise<CandidateRow[]> {
  const result = await client.query(
    `SELECT t.id, t.name, t.project_id, p.name AS project_name, p.color_code AS project_color,
            t.parent_task_id, pt.name AS parent_task_name,
            TO_CHAR(t.start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(t.end_date, 'YYYY-MM-DD') AS end_date,
            COALESCE(t.total_minutes, 0)::float AS total_minutes,
            (t.schedule_id IS NOT NULL) AS is_recurring,
            EXISTS (
              SELECT 1 FROM task_work_log twl
              WHERE twl.task_id = t.id
                AND twl.user_id = (SELECT user_id FROM team_members WHERE id = $1)
            ) AS has_logged_time
     FROM tasks t
     JOIN tasks_assignees ta ON ta.task_id = t.id AND ta.team_member_id = $1
     JOIN projects p ON p.id = t.project_id
     JOIN teams team ON team.id = p.team_id AND team.organization_id = $2
     LEFT JOIN tasks pt ON pt.id = t.parent_task_id
     LEFT JOIN task_statuses ts ON ts.id = t.status_id
     LEFT JOIN sys_task_status_categories c ON c.id = ts.category_id
     WHERE t.archived = FALSE
       AND COALESCE(c.is_done, FALSE) = FALSE
       AND COALESCE(t.start_date, t.end_date)::date <= $4::date
       AND COALESCE(t.end_date, t.start_date)::date >= $3::date
     ORDER BY t.start_date NULLS LAST, t.name`,
    [leave.teamMemberId, leave.organizationId, from, to]
  );
  return result.rows;
}

interface ExistingRow {
  task_id: string;
  action: ResolutionAction;
  to_member_id: string | null;
  active: boolean;
}

async function loadExistingResolutions(client: PoolClient, leaveId: string): Promise<Map<string, ExistingRow>> {
  const result = await client.query(
    `SELECT task_id, action, to_member_id, active FROM time_off_task_resolutions WHERE time_off_id = $1`,
    [leaveId]
  );
  return new Map(result.rows.map((row: ExistingRow) => [row.task_id, row]));
}

interface TaskBase {
  id: string;
  start: DayString | null;
  end: DayString | null;
  totalMinutes: number;
}

export interface TaskAdjustments {
  adjustments: TaskHoursAdjustment[];
  /** Members a partial reassign added: assigned, but holding hours only on the leave days. */
  leaveDayOnlyAssigneeIds: string[];
}

/**
 * The hour changes that approved leave makes to each task: the active cover / redistribute / reassign
 * choices. `excludeLeaveId` leaves one leave out, the one being resolved (its own choice is recomputed).
 * Cancelled, rejected and pending leave never counts.
 */
export async function loadTaskAdjustments(
  client: { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  taskIds: string[],
  excludeLeaveId: string | null = null
): Promise<Map<string, TaskAdjustments>> {
  const byTask = new Map<string, TaskAdjustments>();
  if (!taskIds.length) return byTask;

  const result = await client.query(
    `SELECT r.task_id, r.action, r.from_member_id, r.to_member_id, r.to_member_scope, r.day_allocations,
            TO_CHAR(l.start_date, 'YYYY-MM-DD') AS leave_start, TO_CHAR(l.end_date, 'YYYY-MM-DD') AS leave_end
     FROM time_off_task_resolutions r
     JOIN member_time_off l ON l.id = r.time_off_id
     WHERE r.task_id = ANY($1::uuid[])
       AND r.active = TRUE
       AND l.status = 'approved'
       AND ($2::uuid IS NULL OR r.time_off_id <> $2::uuid)
       AND r.action = ANY($3::text[])`,
    [taskIds, excludeLeaveId, ADJUSTING_ACTIONS]
  );

  for (const row of result.rows) {
    const entry = byTask.get(row.task_id) ?? { adjustments: [], leaveDayOnlyAssigneeIds: [] };
    byTask.set(row.task_id, entry);

    // Only the days still inside the leave count (the leave may have been shortened since).
    const allocations = (row.day_allocations as StoredDayAllocation[])
      .filter(allocation => allocation.date >= row.leave_start && allocation.date <= row.leave_end)
      .map(allocation => ({
        date: allocation.date,
        fromHours: Number(allocation.from_hours) || 0,
        to: allocation.to?.map(target => ({ memberId: target.member_id, hours: Number(target.hours) || 0 })),
        spread: allocation.spread?.map(spread => ({ date: spread.date, hours: Number(spread.hours) || 0 })),
      }));
    // The leave-days-only marker follows the days: with none of them left it is stale and is not published.
    if (allocations.length && row.action === "reassign" && row.to_member_scope === "leave_days" && row.to_member_id) {
      entry.leaveDayOnlyAssigneeIds.push(row.to_member_id);
    }
    if (allocations.length) entry.adjustments.push({ memberId: row.from_member_id, dayAllocations: allocations });
  }
  return byTask;
}

/**
 * The shared util's input for each task: its assignees plus the active adjustments of every
 * APPROVED leave except `excludeLeaveId`, the one being resolved (its own choice is recomputed).
 */
async function loadHoursInputs(
  client: PoolClient,
  taskIds: string[],
  excludeLeaveId: string | null
): Promise<Map<string, TaskHoursInput>> {
  const inputs = new Map<string, TaskHoursInput>();
  if (!taskIds.length) return inputs;

  const [tasks, assignees, adjustments] = await Promise.all([
    client.query(
      `SELECT id, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
              COALESCE(total_minutes, 0)::float AS total_minutes
       FROM tasks WHERE id = ANY($1::uuid[])`,
      [taskIds]
    ),
    client.query(`SELECT task_id, team_member_id FROM tasks_assignees WHERE task_id = ANY($1::uuid[])`, [taskIds]),
    loadTaskAdjustments(client, taskIds, excludeLeaveId),
  ]);

  const assigneesByTask = new Map<string, string[]>();
  for (const row of assignees.rows) {
    const list = assigneesByTask.get(row.task_id) ?? [];
    list.push(row.team_member_id);
    assigneesByTask.set(row.task_id, list);
  }

  for (const task of tasks.rows) {
    const extra = adjustments.get(task.id);
    inputs.set(task.id, {
      taskId: task.id,
      startDate: task.start_date,
      endDate: task.end_date,
      totalMinutes: task.total_minutes,
      assigneeIds: assigneesByTask.get(task.id) ?? [],
      leaveDayOnlyAssigneeIds: extra?.leaveDayOnlyAssigneeIds ?? [],
      adjustments: extra?.adjustments ?? [],
    });
  }

  return inputs;
}

async function loadCapacity(
  client: PoolClient,
  memberIds: string[],
  from: DayString,
  to: DayString
): Promise<{ capacity: Record<string, Record<DayString, DayCapacity>>; baseWorking: Record<string, Record<DayString, number>> }> {
  const capacity: Record<string, Record<DayString, DayCapacity>> = {};
  const baseWorking: Record<string, Record<DayString, number>> = {};
  if (!memberIds.length || enumerateDays(from, to).length === 0) return { capacity, baseWorking };

  const result = await client.query(
    `SELECT m.id AS member_id, TO_CHAR(cap.date, 'YYYY-MM-DD') AS date,
            cap.working_hours::float AS working_hours,
            (cap.base_hours - cap.holiday_hours)::float AS base_working,
            (COALESCE(cap.is_full_day_time_off, FALSE) AND cap.time_off_hours > 0) AS full_day_off
     FROM unnest($1::uuid[]) AS m(id)
     CROSS JOIN LATERAL calculate_member_capacity_scoped(m.id, $2::date, $3::date, NULL::uuid[]) cap`,
    [memberIds, from, to]
  );
  for (const row of result.rows) {
    (capacity[row.member_id] ??= {})[row.date] = { working: row.working_hours, fullDayOff: row.full_day_off };
    (baseWorking[row.member_id] ??= {})[row.date] = row.base_working;
  }
  return { capacity, baseWorking };
}

export interface LeaveContext {
  input: PlannerInput;
  result: AffectedTasksResult;
  /** The leave member's candidate tasks and the people involved, for callers that need the names. */
  members: Record<string, PlannerMemberInfo>;
}

const clampRange = (from: DayString, to: DayString): [DayString, DayString] =>
  enumerateDays(from, to).length ? [from, to] : [from, addDays(from, MAX_WINDOW_DAYS - 1)];

/**
 * Everything the planner needs for one leave, read on the given client.
 * With a leave that is already approved the leave member's own capacity is read without it
 * (`base_hours - holiday_hours`), so the numbers are the same before and after approval.
 */
export async function loadLeaveContext(client: PoolClient, leave: LeaveRecord): Promise<LeaveContext> {
  const today = await loadToday(client);
  const memberId = leave.teamMemberId;

  const empty = (calendar: PlannerInput["calendar"], leaveDays: DayString[]): LeaveContext => {
    const input: PlannerInput = {
      leave: { memberId, isFullDay: leave.isFullDay, hoursOff: leave.hoursOff },
      today,
      calendar,
      leaveDays,
      tasks: [],
      capacity: {},
      scheduled: {},
      baseCapacity: {},
      projectPool: {},
      members: {},
    };
    return { input, result: computeAffectedTasks(input), members: {} };
  };

  // Past days are never touched, so the candidate window starts today.
  const windowFrom = leave.startDate > today ? leave.startDate : today;
  const candidates = leave.endDate >= windowFrom ? await loadCandidateTasks(client, leave, windowFrom, leave.endDate) : [];

  // One calendar for everything: the leave plus every task range involved.
  const allDates = [leave.startDate, leave.endDate, ...candidates.flatMap(row => [row.start_date, row.end_date])].filter(
    (value): value is string => !!value
  );
  const [calFrom, calTo] = clampRange(allDates.reduce((a, b) => (a < b ? a : b)), allDates.reduce((a, b) => (a > b ? a : b)));
  const calendar = await loadOrgCalendar(client, leave.organizationId, calFrom, calTo);
  const leaveDays = enumerateDays(leave.startDate, leave.endDate).filter(day => calendar.isWorkingDay(day));

  if (!candidates.length || !leaveDays.some(day => day >= today)) return empty(calendar, leaveDays);

  const liveLeaveDays = leaveDays.filter(day => day >= today);
  const leaveFrom = liveLeaveDays[0];
  const leaveTo = liveLeaveDays[liveLeaveDays.length - 1];

  // Co-assignees and the project pool: the people who might take hours over.
  const candidateIds = candidates.map(row => row.id);
  const projectIds = Array.from(new Set(candidates.map(row => row.project_id)));
  const [coAssignees, poolRows] = await Promise.all([
    client.query(
      `SELECT DISTINCT team_member_id FROM tasks_assignees WHERE task_id = ANY($1::uuid[]) AND team_member_id <> $2`,
      [candidateIds, memberId]
    ),
    client.query(
      `SELECT pm.project_id, pm.team_member_id
       FROM project_members pm
       JOIN team_members tm ON tm.id = pm.team_member_id
       WHERE pm.project_id = ANY($1::uuid[])
         AND pm.team_member_id <> $2
         AND tm.active = TRUE
         AND COALESCE(tm.is_guest, FALSE) = FALSE`,
      [projectIds, memberId]
    ),
  ]);

  const projectPool: Record<string, string[]> = {};
  for (const row of poolRows.rows) (projectPool[row.project_id] ??= []).push(row.team_member_id);
  const otherIds = Array.from(
    new Set<string>([...coAssignees.rows.map(row => row.team_member_id), ...poolRows.rows.map(row => row.team_member_id)])
  );

  // Hours everybody already has scheduled: each person's non-archived, not-done tasks in the window.
  const taskStarts = candidates.map(row => row.start_date ?? row.end_date).filter((v): v is string => !!v);
  const taskEnds = candidates.map(row => row.end_date ?? row.start_date).filter((v): v is string => !!v);
  const [memberFrom, memberTo] = clampRange(
    [leaveFrom, ...taskStarts].reduce((a, b) => (a < b ? a : b)),
    [leaveTo, ...taskEnds].reduce((a, b) => (a > b ? a : b))
  );
  const scheduleWindowFrom = memberFrom;
  const scheduleWindowTo = memberTo;

  const scheduleTaskRows = await client.query(
    `SELECT DISTINCT ta.task_id
     FROM tasks_assignees ta
     JOIN tasks t ON t.id = ta.task_id
     LEFT JOIN task_statuses ts ON ts.id = t.status_id
     LEFT JOIN sys_task_status_categories c ON c.id = ts.category_id
     WHERE ta.team_member_id = ANY($1::uuid[])
       AND t.archived = FALSE
       AND COALESCE(c.is_done, FALSE) = FALSE
       AND COALESCE(t.start_date, t.end_date)::date <= $3::date
       AND COALESCE(t.end_date, t.start_date)::date >= $2::date`,
    [[memberId, ...otherIds], scheduleWindowFrom, scheduleWindowTo]
  );
  const scheduleTaskIds = Array.from(new Set<string>([...candidateIds, ...scheduleTaskRows.rows.map(row => row.task_id)]));
  const inputs = await loadHoursInputs(client, scheduleTaskIds, leave.id);

  // Capacity: the leave member over the tasks' range, everyone else over the leave days only.
  const [own, others] = await Promise.all([
    loadCapacity(client, [memberId], memberFrom, memberTo),
    loadCapacity(client, otherIds, leaveFrom, leaveTo),
  ]);
  const capacity = { ...others.capacity, ...own.capacity };

  const everyone = [memberId, ...otherIds];
  const scheduled: PlannerInput["scheduled"] = {};
  const allInputs = Array.from(inputs.values());
  scheduled[memberId] = scheduledHoursForMember(allInputs, memberId, memberFrom, memberTo, calendar);
  for (const id of otherIds) scheduled[id] = scheduledHoursForMember(allInputs, id, leaveFrom, leaveTo, calendar);

  const memberRows = await client.query(
    `SELECT team_member_id, name, avatar_url FROM team_member_info_view WHERE team_member_id = ANY($1::uuid[])`,
    [everyone]
  );
  const members: Record<string, PlannerMemberInfo> = {};
  for (const row of memberRows.rows) members[row.team_member_id] = { name: row.name ?? "", avatarUrl: row.avatar_url ?? null };

  const existing = await loadExistingResolutions(client, leave.id);
  const tasks: PlannerTask[] = candidates.map(row => {
    const existingRow = existing.get(row.id);
    return {
      taskId: row.id,
      name: row.name,
      projectId: row.project_id,
      projectName: row.project_name,
      projectColor: row.project_color,
      parentTaskId: row.parent_task_id,
      parentTaskName: row.parent_task_name,
      startDate: row.start_date,
      endDate: row.end_date,
      totalMinutes: row.total_minutes,
      isRecurring: row.is_recurring,
      hasLoggedTime: row.has_logged_time,
      hoursInput: inputs.get(row.id) ?? {
        taskId: row.id,
        startDate: row.start_date,
        endDate: row.end_date,
        totalMinutes: row.total_minutes,
        assigneeIds: [memberId],
      },
      existing:
        existingRow && existingRow.active
          ? { action: existingRow.action, toMemberId: existingRow.to_member_id, active: true }
          : null,
    };
  });

  // Cover and redistribute already decided for this leave still use people's time.
  const decidedIds = tasks.filter(task => task.existing && ADJUSTING_ACTIONS.includes(task.existing.action)).map(task => task.taskId);
  const standing = Object.fromEntries(await loadHoursInputs(client, decidedIds, null));

  const input: PlannerInput = {
    standing,
    leave: { memberId, isFullDay: leave.isFullDay, hoursOff: leave.hoursOff },
    today,
    calendar,
    leaveDays,
    tasks,
    capacity,
    scheduled,
    baseCapacity: own.baseWorking[memberId] ?? {},
    projectPool,
    members,
  };
  return { input, result: computeAffectedTasks(input), members };
}

/**
 * How many tasks still need a decision: they overlap the leave's remaining working days and have no
 * active resolution. Cheap (no capacity or schedule), so create/update can return it.
 */
export async function countConflictingTasks(client: PoolClient, leave: LeaveRecord): Promise<number> {
  const today = await loadToday(client);
  const from = leave.startDate > today ? leave.startDate : today;
  if (leave.endDate < from) return 0;

  const candidates = await loadCandidateTasks(client, leave, from, leave.endDate);
  if (!candidates.length) return 0;

  const calendar = await loadOrgCalendar(client, leave.organizationId, from, leave.endDate);
  const liveDays = enumerateDays(from, leave.endDate).filter(day => calendar.isWorkingDay(day));
  if (!liveDays.length) return 0;

  const existing = await loadExistingResolutions(client, leave.id);
  return candidates.filter(row => {
    const start = row.start_date ?? row.end_date;
    const end = row.end_date ?? row.start_date;
    if (!start || !end || !liveDays.some(day => day >= start && day <= end)) return false;
    return !existing.get(row.id)?.active;
  }).length;
}

/**
 * After an Owner/Admin changes the dates of an approved leave (Q18): the choices made for the old days
 * stop applying. Rows are kept for the record and marked inactive. Any leave-days-only member added
 * by a deactivated `reassign` is removed from the task in the same transaction (unless they logged
 * time or the actor cannot edit the task).
 */
export async function deactivateStaleResolutions(
  client: PoolClient,
  leaveId: string,
  newStart: DayString,
  newEnd: DayString,
  actor?: { userId: string; session: Parameters<typeof canUserEditTask>[2] }
): Promise<AssigneeChangeEvent[]> {
  let events: AssigneeChangeEvent[] = [];
  if (actor) {
    const staleReassigns = await client.query(
      `SELECT r.task_id
       FROM time_off_task_resolutions r
       WHERE r.time_off_id = $1
         AND r.active = TRUE
         AND r.action = 'reassign'
         AND r.to_member_scope = 'leave_days'
         AND jsonb_array_length(r.day_allocations) > 0
         AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(r.day_allocations) a
           WHERE (a->>'date') >= $2 AND (a->>'date') <= $3
         )`,
      [leaveId, newStart, newEnd]
    );
    const taskIds = staleReassigns.rows.map((row: { task_id: string }) => row.task_id);
    if (taskIds.length) {
      const removal = await removeAddedMembers(client, {
        leaveId,
        taskIds,
        actorUserId: actor.userId,
        session: actor.session,
      });
      events = removal.events;
    }
  }

  await client.query(
    `UPDATE time_off_task_resolutions r
     SET active = FALSE
     WHERE r.time_off_id = $1
       AND r.active = TRUE
       AND (
         -- a decision to keep was made for the old days
         r.action = 'keep'
         -- an override whose every allocated day left the leave
         OR (
           r.action = ANY($4::text[])
           AND jsonb_array_length(r.day_allocations) > 0
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_array_elements(r.day_allocations) a
             WHERE (a->>'date') >= $2 AND (a->>'date') <= $3
           )
         )
       )`,
    [leaveId, newStart, newEnd, ADJUSTING_ACTIONS]
  );

  return events;
}

export interface ApplyResult {
  resolutions: Array<{ task_id: string; action: ResolutionAction; to_member_id: string | null; hours_moved: number }>;
  events: AssigneeChangeEvent[];
  warnings: string[];
}

/**
 * Applies the approver's choices for one leave on `client` (the caller's open transaction).
 *
 * The numbers are read again here, after locking the tasks, so a choice made on stale data is refused
 * with a 409 instead of being applied. Notifications are NOT sent: the caller publishes `events`
 * after COMMIT.
 */
export async function applyResolutions(
  client: PoolClient,
  params: {
    leave: LeaveRecord;
    choices: ResolutionChoice[];
    actor: { userId: string; session: Parameters<typeof canUserEditTask>[2] };
    /** approve: undecided tasks are recorded as "keep". resolve: they keep what they have. */
    mode: "approve" | "resolve";
  }
): Promise<ApplyResult> {
  const { leave, choices, actor, mode } = params;
  const warnings: string[] = [];

  const seen = new Set<string>();
  for (const choice of choices) {
    if (seen.has(choice.task_id)) throw new ResolutionConflictError("A task appears twice in the resolutions", 400);
    seen.add(choice.task_id);
  }

  // Two approvals touching the same task wait for each other; sorted so they cannot deadlock.
  for (const taskId of Array.from(seen).sort()) {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [taskId]);
  }
  // Ordinary task writers (quick assign/remove) do not take that advisory lock. Share-locking the
  // assignment rows makes a concurrent remove wait for this commit, so every cover/redistribute below
  // is planned on an assignee set that cannot change until the decision is stored.
  if (seen.size) {
    // Task rows first, then assignment rows: the order the assignee-replacement handler uses, so the
    // two serialize instead of deadlocking or losing an edit.
    await client.query(`SELECT 1 FROM tasks WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [Array.from(seen)]);
    await client.query(
      `SELECT 1 FROM tasks_assignees WHERE task_id = ANY($1::uuid[]) ORDER BY task_id, team_member_id FOR SHARE`,
      [Array.from(seen)]
    );
  }

  const context = await loadLeaveContext(client, leave);
  const byTask = new Map(context.result.tasks.map(task => [task.task_id, task]));
  const existing = await loadExistingResolutions(client, leave.id);

  const events: AssigneeChangeEvent[] = [];
  const written: ApplyResult["resolutions"] = [];

  // Every choice is checked, then all of them are planned together, before anything is written.
  for (const choice of choices) {
    const task = byTask.get(choice.task_id);
    if (!task) {
      throw new ResolutionConflictError("A task in your choices is no longer affected by this time off. Reload and try again.");
    }
    if (task.locked) {
      throw new ResolutionConflictError(`"${task.name}" was already reassigned or unassigned for this time off.`);
    }
    if (choice.action !== "keep" && !(await canUserEditTask(actor.userId, task.task_id, actor.session, client))) {
      throw new ResolutionConflictError(`You are not allowed to change "${task.name}".`, 403);
    }
    // Changing assignees needs active membership of the task's own workspace, as the ordinary
    // assignment path does; organization scope alone is not enough.
    if (choice.action !== "keep") {
      const membership = await client.query(
        `SELECT 1
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = $2 AND tm.active = TRUE
         WHERE t.id = $1
         LIMIT 1`,
        [task.task_id, actor.userId]
      );
      if (!membership.rows.length) {
        throw new ResolutionConflictError(`You are not allowed to change "${task.name}".`, 403);
      }
    }
  }

  const planned = planResolutions(
    context.input,
    choices.map(choice => ({ taskId: choice.task_id, action: choice.action, toMemberId: choice.to_member_id }))
  );

  for (const choice of choices) {
    const { task, built } = planned.get(choice.task_id)!;

    if (choice.action === "redistribute" && task.redistribute && !task.redistribute.fits) {
      warnings.push(`"${task.name}": the member goes over capacity on some days after redistributing.`);
    }
    if (choice.action === "reassign") {
      const target = task.free_members.find(member => member.member_id === choice.to_member_id);
      if (target && !target.enough) warnings.push(`"${task.name}": ${target.name} does not have enough free time.`);
      const assigned = await applyTaskAssigneeChange(client, {
        taskId: task.task_id,
        teamMemberId: choice.to_member_id as string,
        mode: "assign",
        actorUserId: actor.userId,
      });
      // Someone put them on the task meanwhile: that assignment is not ours to restrict or remove.
      if (!assigned) {
        throw new ResolutionConflictError(`The chosen member is already on "${task.name}". Reload and choose again.`);
      }
      events.push(assigned);
    }
    if (choice.action === "unassign" || (choice.action === "reassign" && built.removeLeaveMember)) {
      const removed = await applyTaskAssigneeChange(client, {
        taskId: task.task_id,
        teamMemberId: leave.teamMemberId,
        mode: "remove",
        actorUserId: actor.userId,
      });
      if (removed) events.push(removed);
    }

    await storeResolution(client, leave, actor.userId, task.task_id, built);
    written.push({
      task_id: task.task_id,
      action: built.action,
      to_member_id: built.toMemberId,
      hours_moved: built.hoursMoved,
    });
  }

  // Tasks nobody decided on. On approval that is an explicit "keep"; on a later resolve, tasks that
  // already have a decision keep it.
  for (const task of context.result.tasks) {
    if (seen.has(task.task_id) || task.locked) continue;
    if (mode === "resolve" && existing.get(task.task_id)?.active) continue;
    await storeResolution(client, leave, actor.userId, task.task_id, {
      action: "keep",
      toMemberId: null,
      toMemberScope: "full",
      hoursMoved: 0,
      dayAllocations: [],
      removeLeaveMember: false,
    });
    written.push({ task_id: task.task_id, action: "keep", to_member_id: null, hours_moved: 0 });
  }

  return { resolutions: written, events, warnings };
}

async function storeResolution(
  client: PoolClient,
  leave: LeaveRecord,
  actorUserId: string,
  taskId: string,
  built: BuiltResolution
): Promise<void> {
  // The previous decision's ownership marker is carried as TEXT so no microseconds are lost
  // through a JavaScript Date.
  const removed = await client.query(
    `DELETE FROM time_off_task_resolutions WHERE time_off_id = $1 AND task_id = $2
     RETURNING active, to_member_id, assignment_created_at::text AS owned_at`,
    [leave.id, taskId]
  );
  const previous = removed.rows[0];
  const carriedOwnedAt =
    built.action === "reassign" && previous?.active && previous.to_member_id === built.toMemberId
      ? previous.owned_at ?? null
      : null;

  // Ownership: the assignment row this decision created. It was created by this very transaction
  // exactly when its created_at equals the transaction timestamp (the column default). A row a project
  // editor created concurrently has another timestamp, so it is never claimed. The value is copied
  // inside SQL, at full precision.
  await client.query(
    `INSERT INTO time_off_task_resolutions
       (time_off_id, task_id, action, from_member_id, to_member_id, to_member_scope, hours_moved, day_allocations, decided_by, assignment_created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9,
       CASE WHEN $3::text = 'reassign' THEN COALESCE(
         (SELECT ta.created_at FROM tasks_assignees ta
           WHERE ta.task_id = $2::uuid AND ta.team_member_id = $5::uuid AND ta.created_at = transaction_timestamp()),
         $10::timestamptz
       ) END)`,
    [
      leave.id,
      taskId,
      built.action,
      leave.teamMemberId,
      built.toMemberId,
      built.toMemberScope,
      built.hoursMoved,
      JSON.stringify(built.dayAllocations),
      actorUserId,
      carriedOwnedAt,
    ]
  );
}

export interface AddedMemberRow {
  task_id: string;
  task_name: string;
  member_id: string;
  member_name: string;
  has_logged_time: boolean;
}

/**
 * Members a partial-overlap reassign added to tasks (Q17). Cancelling the leave can take them off again,
 * unless they have logged time on the task.
 */
export async function loadAddedMembers(client: PoolClient, leaveId: string, lockAssignments = false): Promise<AddedMemberRow[]> {
  const result = await client.query(
    `SELECT r.task_id, t.name AS task_name, r.to_member_id AS member_id, i.name AS member_name,
            EXISTS (
              SELECT 1 FROM task_work_log twl WHERE twl.task_id = r.task_id AND twl.user_id = i.user_id
            ) AS has_logged_time
     FROM time_off_task_resolutions r
     JOIN tasks t ON t.id = r.task_id
     JOIN team_member_info_view i ON i.team_member_id = r.to_member_id
     JOIN tasks_assignees ta ON ta.task_id = r.task_id AND ta.team_member_id = r.to_member_id
     WHERE r.time_off_id = $1
       -- Only the assignment THIS decision created. One that was removed and made again by a project
       -- editor has a new created_at and is theirs; rows from before this was recorded are left alone.
       AND r.assignment_created_at IS NOT NULL
       AND ta.created_at = r.assignment_created_at
       AND r.active = TRUE
       AND r.action = 'reassign'
       AND r.to_member_scope = 'leave_days'
     ORDER BY t.name
     ${lockAssignments ? "FOR UPDATE OF ta" : ""}`,
    [leaveId]
  );
  return result.rows;
}

/**
 * Takes the added members off the chosen tasks. Members with logged time stay, whatever was asked.
 * `taskIds` undefined means "all that may be removed", the default of the cancel dialog.
 */
export async function removeAddedMembers(
  client: PoolClient,
  params: { leaveId: string; taskIds?: string[]; actorUserId: string; session: Parameters<typeof canUserEditTask>[2] }
): Promise<{ events: AssigneeChangeEvent[]; kept: AddedMemberRow[] }> {
  // Task rows first, then assignment rows: the same lock order used by applyResolutions so
  // cancellation/date-change and resolution serialize instead of deadlocking.
  const candidateTasks = await client.query(
    `SELECT DISTINCT r.task_id
     FROM time_off_task_resolutions r
     WHERE r.time_off_id = $1
       AND r.active = TRUE
       AND r.action = 'reassign'
       AND r.to_member_scope = 'leave_days'
       AND r.assignment_created_at IS NOT NULL
     ORDER BY r.task_id`,
    [params.leaveId]
  );
  const lockTaskIds = candidateTasks.rows
    .map((row: { task_id: string }) => row.task_id)
    .filter((id: string) => !params.taskIds || params.taskIds.includes(id));
  if (lockTaskIds.length) {
    await client.query(`SELECT 1 FROM tasks WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [lockTaskIds]);
  }

  const added = await loadAddedMembers(client, params.leaveId, true);
  const wanted = params.taskIds ? new Set(params.taskIds) : null;
  const events: AssigneeChangeEvent[] = [];
  const kept: AddedMemberRow[] = [];

  for (const row of added) {
    if (wanted && !wanted.has(row.task_id)) continue;
    if (row.has_logged_time) {
      kept.push(row);
      continue;
    }
    // An org-wide approver may cancel a leave whose tasks sit in another team's projects. Like
    // Resolve, changing a task's assignees needs edit rights on it AND active membership of its
    // workspace; otherwise the member stays.
    if (!(await canUserEditTask(params.actorUserId, row.task_id, params.session, client))) {
      kept.push(row);
      continue;
    }
    const membership = await client.query(
      `SELECT 1
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = $2 AND tm.active = TRUE
       WHERE t.id = $1
       LIMIT 1`,
      [row.task_id, params.actorUserId]
    );
    if (!membership.rows.length) {
      kept.push(row);
      continue;
    }
    const removed = await applyTaskAssigneeChange(client, {
      taskId: row.task_id,
      teamMemberId: row.member_id,
      mode: "remove",
      actorUserId: params.actorUserId,
    });
    if (removed) events.push(removed);
  }
  return { events, kept };
}
