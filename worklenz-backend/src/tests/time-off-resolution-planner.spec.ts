import {
  PlannerInput,
  PlannerTask,
  ResolutionConflictError,
  buildResolution,
  computeAffectedTasks,
  planResolutions,
} from "../services/time-off/time-off-resolution-planner";
import { TaskHoursInput, createWorkingCalendar, taskHoursByDay } from "../shared/task-hours";

// 2026-12-21 is a Monday.
const calendar = createWorkingCalendar({ workingDays: ["monday", "tuesday", "wednesday", "thursday", "friday"] });
const WEEK = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"];

const hoursInput = (over: Partial<TaskHoursInput> = {}): TaskHoursInput => ({
  taskId: "t1",
  startDate: "2026-12-21",
  endDate: "2026-12-24",
  totalMinutes: 480,
  assigneeIds: ["A", "B"],
  ...over,
});

const task = (over: Partial<PlannerTask> = {}): PlannerTask => ({
  taskId: "t1",
  name: "Spec",
  projectId: "p1",
  projectName: "Project",
  projectColor: "#fff",
  parentTaskId: null,
  parentTaskName: null,
  startDate: "2026-12-21",
  endDate: "2026-12-24",
  totalMinutes: 480,
  isRecurring: false,
  hasLoggedTime: false,
  hoursInput: hoursInput(),
  existing: null,
  ...over,
});

const everyDay = <T,>(value: T) => Object.fromEntries(WEEK.map(day => [day, value])) as Record<string, T>;

/** A on leave Wednesday. Everyone has 8h a day; A and B already have 1h each from the task. */
function scenario(over: Partial<PlannerInput> = {}, scheduledOver: Record<string, Record<string, number>> = {}): PlannerInput {
  const members = ["A", "B", "C", "D"];
  return {
    leave: { memberId: "A", isFullDay: true, hoursOff: null },
    today: "2026-12-01",
    calendar,
    leaveDays: ["2026-12-23"],
    tasks: [task()],
    capacity: Object.fromEntries(members.map(id => [id, everyDay({ working: 8, fullDayOff: false })])),
    scheduled: {
      A: everyDay(1),
      B: everyDay(1),
      C: everyDay(0),
      D: everyDay(7),
      ...scheduledOver,
    },
    baseCapacity: everyDay(8),
    projectPool: { p1: ["A", "B", "C", "D"] },
    members: Object.fromEntries(members.map(id => [id, { name: `Member ${id}`, avatarUrl: null }])),
    ...over,
  };
}

describe("computeAffectedTasks", () => {
  it("lists a task that overlaps the leave days, with the leave member's share", () => {
    const { tasks, summary } = computeAffectedTasks(scenario());
    expect(tasks).toHaveLength(1);
    expect(tasks[0].days).toEqual([
      {
        date: "2026-12-23",
        needed_hours: 1,
        co_assignees: [{ member_id: "B", name: "Member B", free_hours: 7 }],
        coverable: true,
      },
    ]);
    expect(summary).toEqual({ tasks_count: 1, total_needed_hours: 1 });
  });

  it("leaves out tasks that do not touch a leave day, and past days", () => {
    const input = scenario({ tasks: [task({ startDate: "2026-12-21", endDate: "2026-12-22", hoursInput: hoursInput({ endDate: "2026-12-22" }) })] });
    expect(computeAffectedTasks(input).tasks).toEqual([]);
    expect(computeAffectedTasks(scenario({ today: "2026-12-24" })).tasks).toEqual([]);
  });

  describe("suggestion order (Q5)", () => {
    it("1. cover when the co-assignees have time on every leave day", () => {
      expect(computeAffectedTasks(scenario()).tasks[0].suggested).toEqual({ action: "cover_by_coassignee" });
    });

    it("2. redistribute, only when cover does not fit and the leave member's other days can take it", () => {
      const input = scenario({}, { B: { ...everyDay(1), "2026-12-23": 8 } });
      const [result] = computeAffectedTasks(input).tasks;
      expect(result.days[0].coverable).toBe(false);
      expect(result.disabled_actions).toContainEqual({
        action: "cover_by_coassignee",
        reason: "The other assignees do not have enough free time on 2026-12-23",
      });
      expect(result.redistribute).toMatchObject({ available: true, fits: true });
      expect(result.redistribute!.per_day.map(day => day.date)).toEqual(["2026-12-21", "2026-12-22", "2026-12-24"]);
      expect(result.redistribute!.per_day[0]).toMatchObject({ current_hours: 1, added_hours: 0.33, resulting_hours: 1.33, capacity: 8, over: false });
      expect(result.suggested).toEqual({ action: "redistribute" });
    });

    it("3. a free member when neither fits; the one with the most free time first", () => {
      // One-day task: nothing to redistribute onto.
      const oneDay = task({
        startDate: "2026-12-23",
        endDate: "2026-12-23",
        hoursInput: hoursInput({ startDate: "2026-12-23", endDate: "2026-12-23", assigneeIds: ["A"] }),
      });
      const [result] = computeAffectedTasks(scenario({ tasks: [oneDay] })).tasks;
      expect(result.days[0].needed_hours).toBe(8);
      expect(result.redistribute).toBeNull();
      expect(result.free_members.map(m => [m.member_id, m.min_free_hours, m.enough])).toEqual([
        ["C", 8, true],
        ["B", 7, false],
        ["D", 1, false],
      ]);
      expect(result.suggested).toEqual({ action: "reassign", to_member_id: "C" });
    });

    it("4. unassign when nobody has enough time but someone else stays on the task", () => {
      const input = scenario({ projectPool: { p1: ["A", "B"] } }, { B: { ...everyDay(1), "2026-12-23": 8 } });
      const oneDayShared = task({
        startDate: "2026-12-23",
        endDate: "2026-12-23",
        hoursInput: hoursInput({ startDate: "2026-12-23", endDate: "2026-12-23", assigneeIds: ["A", "B"] }),
      });
      const [result] = computeAffectedTasks({ ...input, tasks: [oneDayShared] }).tasks;
      expect(result.suggested).toEqual({ action: "unassign" });
    });

    it("5. keep otherwise, never unassigning the only assignee by default", () => {
      const oneDaySolo = task({
        startDate: "2026-12-23",
        endDate: "2026-12-23",
        hoursInput: hoursInput({ startDate: "2026-12-23", endDate: "2026-12-23", assigneeIds: ["A"] }),
      });
      const [result] = computeAffectedTasks(scenario({ projectPool: { p1: ["A"] }, tasks: [oneDaySolo] })).tasks;
      expect(result.suggested).toEqual({ action: "keep" });
      expect(result.disabled_actions).toContainEqual({ action: "reassign", reason: "No project member is available to take this task" });
    });
  });

  it("excludes pool members who are off the whole day, and members already on the task", () => {
    const input = scenario({
      capacity: {
        ...scenario().capacity,
        C: { ...everyDay({ working: 8, fullDayOff: false }), "2026-12-23": { working: 0, fullDayOff: true } },
      },
    });
    const ids = computeAffectedTasks(input).tasks[0].free_members.map(m => m.member_id);
    expect(ids).toEqual(["D"]);
  });

  it("keeps a partly-off member in the pool with less free time instead of excluding them", () => {
    const input = scenario({
      capacity: {
        ...scenario().capacity,
        C: { ...everyDay({ working: 8, fullDayOff: false }), "2026-12-23": { working: 4, fullDayOff: false } },
      },
    });
    const free = computeAffectedTasks(input).tasks[0].free_members.find(m => m.member_id === "C");
    expect(free?.min_free_hours).toBe(4);
  });

  it("a partial-day leave moves only the hours off", () => {
    const input = scenario({ leave: { memberId: "A", isFullDay: false, hoursOff: 0.5 } });
    expect(computeAffectedTasks(input).tasks[0].days[0].needed_hours).toBe(0.5);
    const big = scenario({ leave: { memberId: "A", isFullDay: false, hoursOff: 4 } });
    expect(computeAffectedTasks(big).tasks[0].days[0].needed_hours).toBe(1); // the share is only 1h
  });

  it("lists an un-estimated task with nothing to move and suggests keep", () => {
    const input = scenario({
      tasks: [task({ totalMinutes: 0, hoursInput: hoursInput({ totalMinutes: 0 }) })],
    });
    const [result] = computeAffectedTasks(input).tasks;
    expect(result.total_needed_hours).toBe(0);
    expect(result.suggested).toEqual({ action: "keep" });
    expect(result.disabled_actions.map(d => d.action)).toEqual(["cover_by_coassignee", "redistribute"]);
  });

  it("marks a task that was already reassigned as locked", () => {
    const input = scenario({ tasks: [task({ existing: { action: "reassign", toMemberId: "C", active: true } })] });
    const [result] = computeAffectedTasks(input).tasks;
    expect(result.locked).toBe(true);
    expect(result.existing_resolution).toEqual({ action: "reassign", to_member_id: "C" });
  });

  it("flags a redistribute that pushes the member over capacity, without blocking it", () => {
    const input = scenario({}, { A: { ...everyDay(7.9) }, B: { ...everyDay(1), "2026-12-23": 8 } });
    const [result] = computeAffectedTasks(input).tasks;
    expect(result.redistribute).toMatchObject({ available: true, fits: false });
    expect(result.redistribute!.per_day.every(day => day.over)).toBe(true);
  });
});

describe("buildResolution", () => {
  const plan = (input = scenario()) => {
    const [affected] = computeAffectedTasks(input).tasks;
    return { input, affected };
  };

  it("cover: splits each day's hours between the co-assignees in proportion to their free time", () => {
    // 3 assignees, 24h over 4 days: A needs 2h on Wednesday. B has 6h free, C has 2h free.
    const input = scenario(
      { tasks: [task({ hoursInput: hoursInput({ totalMinutes: 1440, assigneeIds: ["A", "B", "C"] }) })] },
      { B: { ...everyDay(0), "2026-12-23": 2 }, C: { ...everyDay(0), "2026-12-23": 6 } }
    );
    const { affected } = plan(input);
    expect(affected.days[0].needed_hours).toBe(2);

    const built = buildResolution(affected, { action: "cover_by_coassignee" }, input);
    expect(built.hoursMoved).toBe(2);
    expect(built.dayAllocations).toEqual([
      {
        date: "2026-12-23",
        from_hours: 2,
        to: [
          { member_id: "B", hours: 1.5 },
          { member_id: "C", hours: 0.5 },
        ],
      },
    ]);
  });

  it("cover: refuses with a 409 when the free time is gone", () => {
    const input = scenario({}, { B: { ...everyDay(1), "2026-12-23": 8 } });
    const { affected } = plan(input);
    expect(() => buildResolution(affected, { action: "cover_by_coassignee" }, input)).toThrow(ResolutionConflictError);
  });

  it("redistribute: moves each leave day's hours evenly onto the other working days", () => {
    const input = scenario();
    const { affected } = plan(input);
    const built = buildResolution(affected, { action: "redistribute" }, input);
    expect(built.dayAllocations).toEqual([
      {
        date: "2026-12-23",
        from_hours: 1,
        spread: [
          { date: "2026-12-21", hours: 0.33 },
          { date: "2026-12-22", hours: 0.33 },
          { date: "2026-12-24", hours: 0.34 },
        ],
      },
    ]);
  });

  it("reassign, task only partly on leave (Q6 rule 2): the new member holds the leave day only", () => {
    const input = scenario();
    const { affected } = plan(input);
    const built = buildResolution(affected, { action: "reassign", toMemberId: "C" }, input);
    expect(built).toMatchObject({
      action: "reassign",
      toMemberId: "C",
      toMemberScope: "leave_days",
      hoursMoved: 1,
      removeLeaveMember: false,
      dayAllocations: [{ date: "2026-12-23", from_hours: 1, to: [{ member_id: "C", hours: 1 }] }],
    });

    // The worked example of the plan: A 1/1/0/1, B 1/1/1/1, C 0/0/1/0, 8h in total.
    const adjusted: TaskHoursInput = {
      ...hoursInput({ assigneeIds: ["A", "B", "C"] }),
      leaveDayOnlyAssigneeIds: ["C"],
      adjustments: [
        {
          memberId: "A",
          dayAllocations: built.dayAllocations.map(a => ({
            date: a.date,
            fromHours: a.from_hours,
            to: a.to!.map(t => ({ memberId: t.member_id, hours: t.hours })),
          })),
        },
      ],
    };
    const hours = (id: string) => Object.values(taskHoursByDay(adjusted, id, "2026-12-21", "2026-12-24", calendar));
    expect(hours("A")).toEqual([1, 1, 0, 1]);
    expect(hours("B")).toEqual([1, 1, 1, 1]);
    expect(hours("C")).toEqual([0, 0, 1, 0]);
  });

  it("reassign, task fully on leave days (Q6 rule 1): the new member replaces the leave member", () => {
    const wednesdayOnly = task({
      startDate: "2026-12-23",
      endDate: "2026-12-23",
      hoursInput: hoursInput({ startDate: "2026-12-23", endDate: "2026-12-23", assigneeIds: ["A"] }),
    });
    const input = scenario({ tasks: [wednesdayOnly] });
    const { affected } = plan(input);
    const built = buildResolution(affected, { action: "reassign", toMemberId: "C" }, input);
    expect(built).toMatchObject({ toMemberScope: "full", removeLeaveMember: true, dayAllocations: [], hoursMoved: 8 });
  });

  it("reassign, partial-day leave on a one-day task: no full replacement", () => {
    const wednesdayOnly = task({
      startDate: "2026-12-23",
      endDate: "2026-12-23",
      hoursInput: hoursInput({ startDate: "2026-12-23", endDate: "2026-12-23", assigneeIds: ["A"] }),
    });
    const input = scenario({ tasks: [wednesdayOnly], leave: { memberId: "A", isFullDay: false, hoursOff: 4 } });
    const { affected } = plan(input);
    const built = buildResolution(affected, { action: "reassign", toMemberId: "C" }, input);
    expect(built).toMatchObject({ toMemberScope: "leave_days", removeLeaveMember: false });
  });

  it("reassign, leave that includes days already past: no full replacement", () => {
    const input = scenario({
      today: "2026-12-23",
      leaveDays: ["2026-12-22", "2026-12-23"],
      tasks: [
        task({
          startDate: "2026-12-22",
          endDate: "2026-12-23",
          hoursInput: hoursInput({ startDate: "2026-12-22", endDate: "2026-12-23", assigneeIds: ["A"] }),
        }),
      ],
    });
    const { affected } = plan(input);
    const built = buildResolution(affected, { action: "reassign", toMemberId: "C" }, input);
    expect(built).toMatchObject({ toMemberScope: "leave_days", removeLeaveMember: false });
  });

  it("reassign: refuses someone who is not in the fresh pool", () => {
    const input = scenario();
    const { affected } = plan(input);
    expect(() => buildResolution(affected, { action: "reassign", toMemberId: "B" }, input)).toThrow(ResolutionConflictError);
    expect(() => buildResolution(affected, { action: "reassign" }, input)).toThrow(ResolutionConflictError);
  });

  it("keep and unassign carry no hours", () => {
    const { input, affected } = plan();
    for (const action of ["keep", "unassign"] as const) {
      expect(buildResolution(affected, { action }, input)).toMatchObject({ action, hoursMoved: 0, dayAllocations: [] });
    }
  });
});

describe("planResolutions: capacity is shared by the whole plan", () => {
  const second = task({ taskId: "t2", name: "Other", hoursInput: hoursInput({ taskId: "t2" }) });
  /** B has exactly 1h free on Wednesday: enough to cover one of the two tasks. */
  const twoTasks = (over: Partial<PlannerInput> = {}) =>
    scenario({ tasks: [task(), second], ...over }, { A: everyDay(2), B: everyDay(7) });
  const cover = (taskId: string) => ({ taskId, action: "cover_by_coassignee" as const });

  it("each task alone looks coverable", () => {
    expect(computeAffectedTasks(twoTasks()).tasks.map(t => t.days[0].coverable)).toEqual([true, true]);
  });

  it("refuses two covers that need the same free hour", () => {
    expect(() => planResolutions(twoTasks(), [cover("t1"), cover("t2")])).toThrow(ResolutionConflictError);
  });

  it("checks cover against a reassign listed after it", () => {
    const input = twoTasks();
    input.tasks[1] = { ...second, hoursInput: hoursInput({ taskId: "t2", assigneeIds: ["A"] }) };
    input.projectPool = { p1: ["B"] };
    expect(() => planResolutions(input, [cover("t1"), { taskId: "t2", action: "reassign", toMemberId: "B" }])).toThrow(
      ResolutionConflictError
    );
  });

  it("warns through the figures when two reassigns go to the same person", () => {
    const planned = planResolutions(twoTasks({ scheduled: { A: everyDay(2), C: everyDay(7) } }), [
      { taskId: "t1", action: "reassign", toMemberId: "C" },
      { taskId: "t2", action: "reassign", toMemberId: "C" },
    ]);
    const enough = ["t1", "t2"].map(id => planned.get(id)!.task.free_members.find(m => m.member_id === "C")!.enough);
    expect(enough).toEqual([true, false]);
  });

  it("counts the cover already decided for another task of this leave", () => {
    const standing = {
      t2: hoursInput({
        taskId: "t2",
        adjustments: [
          { memberId: "A", dayAllocations: [{ date: "2026-12-23", fromHours: 1, to: [{ memberId: "B", hours: 1 }] }] },
        ],
      }),
    };
    const input = twoTasks({ standing });
    expect(computeAffectedTasks(input).tasks.map(t => t.days[0].coverable)).toEqual([false, true]);
    expect(() => planResolutions(input, [cover("t1")])).toThrow(ResolutionConflictError);
    // Deciding t2 again gives its hour back.
    expect(() => planResolutions(input, [cover("t1"), { taskId: "t2", action: "keep" }])).not.toThrow();
  });
});
