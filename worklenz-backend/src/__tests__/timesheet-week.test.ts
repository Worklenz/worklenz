import { computeWeekBounds, computeWeekHours, snapToWeekStart } from "../shared/timesheet-week";
import { HolidayRow, LeaveRow, WeekHoursInput } from "../shared/timesheet-week.types";

const H = 3600;
const MON_FRI = ["monday", "tuesday", "wednesday", "thursday", "friday"];
// Monday 2026-03-02 .. Sunday 2026-03-08, UTC
const WEEK = "2026-03-02";

const holiday = (date: string, isRecurring = false): HolidayRow => ({ date, isRecurring, name: `Holiday ${date}` });
const leave = (
  startDate: string,
  endDate: string,
  extra: Partial<LeaveRow> = {}
): LeaveRow => ({ startDate, endDate, isFullDay: true, hoursOff: null, status: "approved", ...extra });

const week = (overrides: Partial<WeekHoursInput> = {}) =>
  computeWeekHours({
    bounds: computeWeekBounds(WEEK, "UTC"),
    hoursPerDay: 8,
    workingDays: MON_FRI,
    holidayRows: [],
    logs: [],
    leave: [],
    weeklyHours: null,
    countTimeOff: true,
    strictSubmit: false,
    ...overrides,
  });

const logAt = (iso: string, hours: number) => ({ createdAt: iso, seconds: hours * H });
function baseInput(bounds: ReturnType<typeof computeWeekBounds>): WeekHoursInput {
  return {
    bounds,
    hoursPerDay: 8,
    workingDays: MON_FRI,
    holidayRows: [],
    logs: [],
    leave: [],
    weeklyHours: null,
    countTimeOff: true,
    strictSubmit: false,
  };
}

const hoursBetween = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 3_600_000;

describe("snapToWeekStart", () => {
  it.each([
    ["2026-03-21", 6, "2026-03-21"], // Saturday on a Saturday start
    ["2026-03-27", 6, "2026-03-21"], // Friday belongs to the Saturday before
    ["2026-03-22", 6, "2026-03-21"],
    ["2026-03-04", 1, "2026-03-02"], // Wednesday, Monday start
    ["2026-03-08", 1, "2026-03-02"], // Sunday still in the Monday week
    ["2026-03-08", 0, "2026-03-08"], // Sunday start
  ])("%s with week_start_day %i is %s", (day, startDay, expected) => {
    expect(snapToWeekStart(day, startDay)).toBe(expected);
  });

  it("rejects things that are not a real day", () => {
    expect(() => snapToWeekStart("2026-02-30", 1)).toThrow();
    expect(() => snapToWeekStart("tomorrow", 1)).toThrow();
  });
});

describe("1. week bounds (Saturday to Friday)", () => {
  const saturday = "2026-03-21";

  it("Asia/Colombo (UTC+5:30): 7 local days, and 23:30 local belongs to Friday", () => {
    const bounds = computeWeekBounds(saturday, "Asia/Colombo");
    expect(bounds.days).toEqual([
      "2026-03-21", "2026-03-22", "2026-03-23", "2026-03-24", "2026-03-25", "2026-03-26", "2026-03-27",
    ]);
    expect(bounds.periodStart.toISOString()).toBe("2026-03-20T18:30:00.000Z");
    expect(bounds.periodEnd.toISOString()).toBe("2026-03-27T18:30:00.000Z");

    const inWeek = computeWeekHours({
      ...baseInput(bounds),
      logs: [logAt("2026-03-27T18:00:00Z", 1), logAt("2026-03-27T18:30:00Z", 2)], // 23:30 Fri, 00:00 Sat
    });
    expect(inWeek.days[6].loggedSeconds).toBe(1 * H);
    expect(inWeek.loggedSeconds).toBe(1 * H); // the 00:00 Saturday log is next week
  });

  it("UTC-8: 23:30 local on Friday is Saturday in UTC but still Friday here", () => {
    const bounds = computeWeekBounds(saturday, "Etc/GMT+8");
    expect(bounds.periodStart.toISOString()).toBe("2026-03-21T08:00:00.000Z");
    expect(bounds.periodEnd.toISOString()).toBe("2026-03-28T08:00:00.000Z");
    const result = computeWeekHours({ ...baseInput(bounds), logs: [logAt("2026-03-28T07:30:00Z", 3)] });
    expect(result.days[6].date).toBe("2026-03-27");
    expect(result.days[6].loggedSeconds).toBe(3 * H);
  });

  it("UTC: the week is exactly 168 hours", () => {
    const bounds = computeWeekBounds(saturday, "UTC");
    expect(hoursBetween(bounds.periodStart, bounds.periodEnd)).toBe(168);
    expect(bounds.weekEnd).toBe("2026-03-27");
  });

  it("a Monday start works the same way", () => {
    const bounds = computeWeekBounds(snapToWeekStart("2026-03-04", 1), "Asia/Colombo");
    expect(bounds.weekStart).toBe("2026-03-02");
    expect(bounds.weekEnd).toBe("2026-03-08");
  });

  it("2. a DST week is still 7 local days: 167h in spring, 169h in autumn (Europe/London)", () => {
    const spring = computeWeekBounds("2026-03-23", "Europe/London"); // clocks go forward Sun 29 March
    expect(spring.days).toHaveLength(7);
    expect(hoursBetween(spring.periodStart, spring.periodEnd)).toBe(167);
    expect(spring.periodStart.toISOString()).toBe("2026-03-23T00:00:00.000Z");
    expect(spring.periodEnd.toISOString()).toBe("2026-03-29T23:00:00.000Z");

    const springSaturday = computeWeekBounds("2026-03-28", "Europe/London");
    expect(hoursBetween(springSaturday.periodStart, springSaturday.periodEnd)).toBe(167);

    const autumn = computeWeekBounds("2026-10-19", "Europe/London"); // clocks go back Sun 25 October
    expect(autumn.days).toHaveLength(7);
    expect(hoursBetween(autumn.periodStart, autumn.periodEnd)).toBe(169);
  });

  it("a log in the DST week is bucketed to the right local day", () => {
    const bounds = computeWeekBounds("2026-03-23", "Europe/London");
    // 23:30 BST on Sunday 29 March is 22:30Z, still inside the week; 00:00 BST Monday is 23:00Z, outside.
    const result = computeWeekHours({
      ...baseInput(bounds),
      logs: [logAt("2026-03-29T22:30:00Z", 1), logAt("2026-03-29T23:00:00Z", 5)],
    });
    expect(result.days[6].loggedSeconds).toBe(1 * H);
    expect(result.loggedSeconds).toBe(1 * H);
  });
});

describe("3. required hours", () => {
  it("is hours_per_day x working days (8 x 5 = 40)", () => {
    expect(week().requiredSeconds).toBe(40 * H);
  });

  it.each([
    [0, [] as string[], 40],
    [1, ["2026-03-04"], 32],
    [2, ["2026-03-04", "2026-03-05"], 24],
  ])("with %i holiday(s) on working days required is %j hours", (_count, dates, expected) => {
    expect(week({ holidayRows: dates.map(d => holiday(d)) }).requiredSeconds).toBe(expected * H);
  });

  it("a holiday on a non-working day (Saturday) changes nothing", () => {
    const result = week({ holidayRows: [holiday("2026-03-07")] });
    expect(result.requiredSeconds).toBe(40 * H);
    expect(result.holidays).toEqual([{ date: "2026-03-07", name: "Holiday 2026-03-07" }]);
  });

  it("a recurring holiday from another year matches on month and day", () => {
    expect(week({ holidayRows: [holiday("2019-03-04", true)] }).requiredSeconds).toBe(32 * H);
    expect(week({ holidayRows: [holiday("2019-03-04", false)] }).requiredSeconds).toBe(40 * H);
  });

  it("never goes below 0", () => {
    const all = MON_FRI.map((_, i) => holiday(`2026-03-0${2 + i}`));
    expect(week({ holidayRows: all }).requiredSeconds).toBe(0);
    expect(week({ weeklyHours: 8, holidayRows: all.slice(0, 3) }).requiredSeconds).toBe(0);
  });

  it("4. a part-time override replaces the target, and holidays still reduce it", () => {
    expect(week({ weeklyHours: 20 }).requiredSeconds).toBe(20 * H);
    expect(week({ weeklyHours: 20, holidayRows: [holiday("2026-03-04")] }).requiredSeconds).toBe(12 * H);
  });
});

describe("5. leave and reported hours", () => {
  it("approved full-day leave counts as reported time, and required stays 40 (count_time_off on)", () => {
    const result = week({ logs: [logAt("2026-03-02T10:00:00Z", 10)], leave: [leave("2026-03-03", "2026-03-03")] });
    expect(result.requiredSeconds).toBe(40 * H);
    expect(result.reportedSeconds).toBe((10 + 8) * H);
    expect(result.leaveSeconds).toBe(8 * H);
  });

  it("count_time_off off: leave is not reported and is taken off required (32 / X)", () => {
    const result = week({
      countTimeOff: false,
      logs: [logAt("2026-03-02T10:00:00Z", 10)],
      leave: [leave("2026-03-03", "2026-03-03")],
    });
    expect(result.requiredSeconds).toBe(32 * H);
    expect(result.reportedSeconds).toBe(10 * H);
    expect(result.leaveSeconds).toBe(0);
  });

  it("the same leave booked in two teams counts once (larger value per day)", () => {
    const result = week({
      leave: [
        leave("2026-03-03", "2026-03-04"),
        leave("2026-03-03", "2026-03-04"),
        leave("2026-03-04", "2026-03-04", { isFullDay: false, hoursOff: 3 }),
      ],
    });
    expect(result.leaveSeconds).toBe(16 * H);
  });

  it("a part-day leave counts as its hours, capped at hours_per_day", () => {
    expect(week({ leave: [leave("2026-03-03", "2026-03-03", { isFullDay: false, hoursOff: 3.5 })] }).leaveSeconds).toBe(3.5 * H);
    expect(week({ leave: [leave("2026-03-03", "2026-03-03", { isFullDay: false, hoursOff: 12 })] }).leaveSeconds).toBe(8 * H);
  });

  it("pending leave is not counted, but is listed", () => {
    const result = week({
      leave: [leave("2026-03-03", "2026-03-04", { status: "pending" }), leave("2026-03-05", "2026-03-05")],
    });
    expect(result.leaveSeconds).toBe(8 * H);
    expect(result.reportedSeconds).toBe(8 * H);
    expect(result.pendingLeave).toEqual([
      { date: "2026-03-03", seconds: 8 * H },
      { date: "2026-03-04", seconds: 8 * H },
    ]);
  });

  it("leave on a holiday, a weekend, or outside the week is ignored; a multi-day range is clamped", () => {
    const result = week({
      holidayRows: [holiday("2026-03-04")],
      leave: [leave("2026-02-27", "2026-03-10")], // covers 5 working days minus the holiday
    });
    expect(result.leaveSeconds).toBe(4 * 8 * H);
    expect(result.days.find(d => d.date === "2026-03-07")?.leaveSeconds).toBe(0);
    expect(result.days.find(d => d.date === "2026-03-04")?.leaveSeconds).toBe(0);
  });

  it("logs are summed per day across any number of entries", () => {
    const result = week({ logs: [logAt("2026-03-02T09:00:00Z", 2), logAt("2026-03-02T15:00:00Z", 3)] });
    expect(result.days[0].loggedSeconds).toBe(5 * H);
  });
});

describe("worked example with count_time_off off (current-state.md, Time off and timesheets)", () => {
  // Mon: full day approved. Tue: 4 h approved. Wed: full day pending. Logged: Tue 4, Thu 8, Fri 8.
  const rows = (wednesday: "approved" | "pending") => [
    leave("2026-03-02", "2026-03-02"),
    leave("2026-03-03", "2026-03-03", { isFullDay: false, hoursOff: 4 }),
    leave("2026-03-04", "2026-03-04", { status: wednesday }),
  ];
  const logs = [logAt("2026-03-03T10:00:00Z", 4), logAt("2026-03-05T10:00:00Z", 8), logAt("2026-03-06T10:00:00Z", 8)];
  const example = (wednesday: "approved" | "pending", extraLogs: ReturnType<typeof logAt>[] = []) =>
    week({ countTimeOff: false, leave: rows(wednesday), logs: [...logs, ...extraLogs] });

  it.each([
    ["Wed pending", "pending" as const, [] as ReturnType<typeof logAt>[], 28, 20, 8],
    ["Wed approved", "approved" as const, [], 20, 20, 0],
    ["Wed pending, 8 h logged on the leave day", "pending" as const, [logAt("2026-03-02T10:00:00Z", 8)], 28, 28, 0],
  ])("%s: Required %s", (_name, wednesday, extra, required, reported, available) => {
    const result = example(wednesday, extra);
    expect([result.requiredSeconds, result.reportedSeconds, result.availableSeconds]).toEqual([required * H, reported * H, available * H]);
    expect(result.reportedSeconds).toBe(result.loggedSeconds);
    expect(result.leaveSeconds).toBe(0);
    expect(result.countTimeOff).toBe(false);
    expect(result.dailySeconds).toBe(8 * H);
  });

  it("says what Required is made of", () => {
    const result = week({ countTimeOff: false, holidayRows: [holiday("2026-03-06")], leave: [leave("2026-03-02", "2026-03-02")] });
    expect(result.requiredBreakdown).toEqual({ baseSeconds: 40 * H, holidaySeconds: 8 * H, leaveSeconds: 8 * H });
    expect(result.requiredSeconds).toBe(24 * H);
    expect(week({ leave: [leave("2026-03-02", "2026-03-02")] }).requiredBreakdown.leaveSeconds).toBe(0);
  });
});

describe("available and canSubmit", () => {
  const withLogged = (hours: number, strictSubmit: boolean, extra: Partial<WeekHoursInput> = {}) =>
    week({ logs: hours ? [logAt("2026-03-02T10:00:00Z", hours)] : [], strictSubmit, ...extra });

  it.each([
    ["short", 30, false, true, 10],
    ["exact", 40, false, true, 0],
    ["over", 41, false, false, -1],
    ["short, strict", 30, true, false, 10],
    ["exact, strict", 40, true, true, 0],
    ["over, strict", 41, true, false, -1],
  ])("%s week (%ih, strict=%s): canSubmit %s, available %ih", (_label, logged, strict, canSubmit, available) => {
    const result = withLogged(logged, strict);
    expect(result.canSubmit).toBe(canSubmit);
    expect(result.availableSeconds).toBe(available * H);
  });

  it("zero reported with a target above zero cannot be submitted", () => {
    expect(withLogged(0, false).canSubmit).toBe(false);
  });

  it("zero reported with a target of zero can be submitted", () => {
    const allHolidays = MON_FRI.map((_, i) => holiday(`2026-03-0${2 + i}`));
    expect(withLogged(0, false, { holidayRows: allHolidays }).canSubmit).toBe(true);
    expect(withLogged(0, true, { holidayRows: allHolidays }).canSubmit).toBe(true);
  });

  it("one second over is not submittable", () => {
    const result = week({ logs: [{ createdAt: "2026-03-02T10:00:00Z", seconds: 40 * H + 1 }] });
    expect(result.canSubmit).toBe(false);
  });
});
