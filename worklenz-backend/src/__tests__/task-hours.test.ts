import fs from "fs";
import path from "path";

import {
  TaskHoursInput,
  addDays,
  createWorkingCalendar,
  enumerateDays,
  roundHours,
  scheduledHoursForMember,
  taskHoursByDay,
  taskHoursForMemberOnDay,
  taskWorkingDays,
} from "../shared/task-hours";

type Fixture = {
  name: string;
  calendar?: { workingDays: string[]; holidays: string[] };
  task: TaskHoursInput;
  member: string;
  from: string;
  to: string;
  expected: Record<string, number>;
};

const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/task-hours.fixtures.json"), "utf8")) as {
  calendar: { workingDays: string[]; holidays: string[] };
  cases: Fixture[];
};
const defaultCalendar = fixtures.calendar;
const calendarOf = (calendar = defaultCalendar) => createWorkingCalendar(calendar);

describe("task hours (shared fixtures)", () => {
  it.each(fixtures.cases.map(c => [c.name, c] as const))("%s", (_name, fixture) => {
    const result = taskHoursByDay(fixture.task, fixture.member, fixture.from, fixture.to, calendarOf(fixture.calendar));

    expect(Object.keys(result)).toEqual(Object.keys(fixture.expected));
    for (const [day, hours] of Object.entries(fixture.expected)) {
      expect(result[day]).toBeCloseTo(hours, 9);
    }
  });

  it("gives the same figure through the single-day function", () => {
    for (const fixture of fixtures.cases as Fixture[]) {
      for (const [day, hours] of Object.entries(fixture.expected)) {
        expect(
          taskHoursForMemberOnDay(fixture.task, fixture.member, day, calendarOf(fixture.calendar))
        ).toBeCloseTo(hours, 9);
      }
    }
  });

  it("never gives the assignees more than the estimate in total (no double count)", () => {
    const task: TaskHoursInput = {
      taskId: "t", startDate: "2026-12-21", endDate: "2026-12-24", totalMinutes: 720, assigneeIds: ["A", "B", "C"],
    };
    const total = ["A", "B", "C"].reduce(
      (sum, member) =>
        sum + Object.values(taskHoursByDay(task, member, "2026-12-21", "2026-12-24", calendarOf())).reduce((a, b) => a + b, 0),
      0
    );

    expect(total).toBeCloseTo(12, 9);
  });

  it("keeps the estimate whole when a cover, a redistribute and a Q6 reassign are applied", () => {
    const task: TaskHoursInput = {
      taskId: "t", startDate: "2026-12-21", endDate: "2026-12-24", totalMinutes: 480, assigneeIds: ["A", "B", "C"],
      leaveDayOnlyAssigneeIds: ["C"],
      adjustments: [{ memberId: "A", dayAllocations: [{ date: "2026-12-23", fromHours: 1, to: [{ memberId: "C", hours: 1 }] }] }],
    };
    const total = ["A", "B", "C"].reduce(
      (sum, member) =>
        sum + Object.values(taskHoursByDay(task, member, "2026-12-21", "2026-12-24", calendarOf())).reduce((a, b) => a + b, 0),
      0
    );

    expect(total).toBeCloseTo(8, 9);
  });
});

describe("task hours helpers", () => {
  it("sums scheduled hours across tasks per day", () => {
    const tasks: TaskHoursInput[] = [
      { taskId: "1", startDate: "2026-12-21", endDate: "2026-12-22", totalMinutes: 960, assigneeIds: ["A"] },
      { taskId: "2", startDate: "2026-12-22", endDate: "2026-12-22", totalMinutes: 240, assigneeIds: ["A", "B"] },
      { taskId: "3", startDate: "2026-12-21", endDate: "2026-12-22", totalMinutes: 960, assigneeIds: ["B"] },
    ];

    expect(scheduledHoursForMember(tasks, "A", "2026-12-21", "2026-12-23", calendarOf())).toEqual({
      "2026-12-21": 8,
      "2026-12-22": 8 + 2,
      "2026-12-23": 0,
    });
  });

  it("lists a task's working days, skipping weekends and holidays", () => {
    const task: TaskHoursInput = { taskId: "t", startDate: "2026-12-24", endDate: "2026-12-28", totalMinutes: 60, assigneeIds: ["A"] };

    expect(taskWorkingDays(task, calendarOf())).toEqual(["2026-12-24", "2026-12-25", "2026-12-28"]);
    expect(
      taskWorkingDays(task, calendarOf({ workingDays: defaultCalendar.workingDays, holidays: ["2026-12-25"] }))
    ).toEqual(["2026-12-24", "2026-12-28"]);
  });

  it("treats weekday names case-insensitively and a custom working week", () => {
    const sundayToThursday = createWorkingCalendar({ workingDays: ["Sunday", "MONDAY", "tuesday", "Wednesday", "thursday"] });

    expect(sundayToThursday.isWorkingDay("2026-12-27")).toBe(true); // Sunday
    expect(sundayToThursday.isWorkingDay("2026-12-25")).toBe(false); // Friday
  });

  it("does not loop over an absurd range", () => {
    expect(enumerateDays("0001-01-01", "9999-12-31")).toEqual([]);
    expect(enumerateDays("2026-12-23", "2026-12-21")).toEqual([]);
    expect(enumerateDays("2026-12-21", "2026-12-21")).toEqual(["2026-12-21"]);
  });

  it("moves days across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("rounds hours to two decimals at the edge only", () => {
    expect(roundHours(10 / 3)).toBe(3.33);
    expect(roundHours(2.005)).toBe(2.01);
  });

  it("does not change with the machine's time zone", () => {
    const original = process.env.TZ;
    try {
      for (const zone of ["Pacific/Kiritimati", "America/Los_Angeles", "Asia/Colombo"]) {
        process.env.TZ = zone;
        expect(enumerateDays("2026-12-21", "2026-12-23")).toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
        expect(calendarOf().isWorkingDay("2026-12-26")).toBe(false);
        expect(calendarOf().isWorkingDay("2026-12-21")).toBe(true);
      }
    } finally {
      process.env.TZ = original;
    }
  });
});

describe("the frontend copy of the util", () => {
  const frontendRoot = path.join(__dirname, "../../../worklenz-frontend/src/utils");
  const present = fs.existsSync(frontendRoot);
  const maybe = present ? it : it.skip;

  maybe("is byte-identical to the backend file", () => {
    const backend = fs.readFileSync(path.join(__dirname, "../shared/task-hours.ts"), "utf8");
    const frontend = fs.readFileSync(path.join(frontendRoot, "task-hours.ts"), "utf8");

    expect(frontend.replace(/\r\n/g, "\n")).toBe(backend.replace(/\r\n/g, "\n"));
  });

  maybe("runs the same fixtures", () => {
    const backend = fs.readFileSync(path.join(__dirname, "fixtures/task-hours.fixtures.json"), "utf8");
    const frontend = fs.readFileSync(path.join(frontendRoot, "__tests__/task-hours.fixtures.json"), "utf8");

    expect(frontend.replace(/\r\n/g, "\n")).toBe(backend.replace(/\r\n/g, "\n"));
  });
});
