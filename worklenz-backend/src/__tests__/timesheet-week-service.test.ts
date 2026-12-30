jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import { approvedTotals } from "../services/timesheets/my-week.service";
import { getDefaultTimezone, getUserWeekHours } from "../services/timesheets/week.service";
import { Queryable } from "../services/timesheets/timesheet-settings.service";

const H = 3600;
const USER = "user-1";
const ORG = "org-1";

interface World {
  settings: Record<string, unknown> | null;
  member: Record<string, unknown> | null;
  teams: Array<{ is_guest: boolean }>;
  timezone: string | null;
  hoursPerDay: number;
  logs: Array<{ created_at: string; time_spent: number }>;
  leave: Array<Record<string, unknown>>;
  holidays: Array<{ date: string; is_recurring: boolean; name: string }>;
  rows: Map<string, Record<string, unknown>>;
  calls: string[];
}

const newWorld = (overrides: Partial<World> = {}): World => ({
  settings: { enabled: true, approvals_enabled_at: null, week_start_day: 6, weekly_hours: null, count_time_off: true, strict_submit: false },
  member: null,
  teams: [{ is_guest: false }],
  timezone: "Asia/Colombo",
  hoursPerDay: 8,
  logs: [],
  leave: [],
  holidays: [],
  rows: new Map(),
  calls: [],
  ...overrides,
});

/** A fake database that answers by the table the query reads, and honours ON CONFLICT DO NOTHING. */
const fakeDb = (world: World): Queryable & { insertCount: () => number } => {
  let inserts = 0;
  return {
    insertCount: () => inserts,
    async query(text: string, params: unknown[] = []) {
      world.calls.push(text);
      if (text.includes("FROM timesheet_settings")) return { rows: world.settings ? [world.settings] : [] };
      if (text.includes("FROM timesheet_member_settings")) return { rows: world.member ? [world.member] : [] };
      if (text.includes("FROM team_members tm")) {
        return { rows: [{ active_teams: world.teams.length, guest_teams: world.teams.filter(t => t.is_guest).length }] };
      }
      if (text.includes("FROM users u")) return { rows: [{ timezone: world.timezone }] };
      if (text.includes("FROM organizations")) return { rows: [{ hours_per_day: world.hoursPerDay }] };
      if (text.includes("FROM organization_working_days")) return { rows: [] };
      if (text.includes("FROM organization_holidays")) return { rows: world.holidays };
      if (text.includes("FROM task_work_log")) return { rows: world.logs };
      if (text.includes("FROM member_time_off")) return { rows: world.leave };
      if (text.includes("INSERT INTO timesheets")) {
        inserts++;
        const key = String(params[2]);
        if (world.rows.has(key)) return { rows: [] };
        const row = {
          id: `ts-${world.rows.size + 1}`, status: "open", version: 1, submitted_at: null, decided_at: null,
          timezone: params[3], period_start: params[4], period_end: params[5],
        };
        world.rows.set(key, row);
        return { rows: [row] };
      }
      if (text.includes("FROM timesheets")) {
        const row = world.rows.get(String(params[2]));
        return { rows: row ? [row] : [] };
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  };
};

const call = (world: World, day = "2026-03-25", env: Record<string, string | undefined> = {}) =>
  getUserWeekHours(USER, ORG, day, { db: fakeDb(world), env });

describe("getUserWeekHours (mocked database)", () => {
  it("snaps any day to the Saturday start and uses the member's timezone", async () => {
    const result = await call(newWorld());
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.weekStart).toBe("2026-03-21");
    expect(result.weekEnd).toBe("2026-03-27");
    expect(result.timezone).toBe("Asia/Colombo");
    expect(result.timezoneIsDefault).toBe(false);
    expect(result.requiredSeconds).toBe(40 * H);
    expect(result.timesheet?.status).toBe("open");
  });

  it("7. a member without a timezone gets TIMESHEET_DEFAULT_TZ and the flag; UTC when unset or invalid", async () => {
    const withEnv = await call(newWorld({ timezone: null }), "2026-03-25", { TIMESHEET_DEFAULT_TZ: "Asia/Colombo" });
    if (!withEnv.hasTimesheet) throw new Error("expected a timesheet");
    expect(withEnv.timezone).toBe("Asia/Colombo");
    expect(withEnv.timezoneIsDefault).toBe(true);

    const unset = await call(newWorld({ timezone: null }));
    if (!unset.hasTimesheet) throw new Error("expected a timesheet");
    expect(unset.timezone).toBe("UTC");
    expect(getDefaultTimezone({ TIMESHEET_DEFAULT_TZ: "Not/AZone" })).toBe("UTC");
  });

  it("a later timezone change does not move an existing week", async () => {
    const world = newWorld();
    const first = await call(world);
    world.timezone = "Etc/GMT+8";
    const second = await call(world);
    if (!first.hasTimesheet || !second.hasTimesheet) throw new Error("expected timesheets");
    expect(second.timezone).toBe("Asia/Colombo");
    expect(second.periodStart).toEqual(first.periodStart);
    expect(second.periodEnd).toEqual(first.periodEnd);
    // the next week uses the new zone
    const next = await call(world, "2026-04-01");
    if (!next.hasTimesheet) throw new Error("expected a timesheet");
    expect(next.timezone).toBe("Etc/GMT+8");
  });

  it("9. a second call returns the same row and never inserts a duplicate", async () => {
    const world = newWorld();
    const a = await call(world);
    const b = await call(world, "2026-03-23");
    if (!a.hasTimesheet || !b.hasTimesheet) throw new Error("expected timesheets");
    expect(b.timesheet?.id).toBe(a.timesheet?.id);
    expect(world.rows.size).toBe(1);
  });

  it("when the INSERT loses a race (ON CONFLICT does nothing) it reads the winner's row", async () => {
    const world = newWorld();
    const db = fakeDb(world);
    const winner = { id: "winner", status: "open", version: 1, submitted_at: null, decided_at: null,
      timezone: "Asia/Colombo", period_start: new Date(), period_end: new Date() };
    const original = db.query.bind(db);
    let selects = 0;
    db.query = async (text, params) => {
      if (text.includes("FROM timesheets")) {
        // first lookup finds nothing; after the lost insert the row exists
        return { rows: selects++ === 0 ? [] : [winner] };
      }
      if (text.includes("INSERT INTO timesheets")) return { rows: [] };
      return original(text, params);
    };
    const result = await getUserWeekHours(USER, ORG, "2026-03-25", { db, env: {} });
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.timesheet?.id).toBe("winner");
  });

  it("8. exempt members, guests in every team, and orgs with approvals off have no timesheet", async () => {
    expect(await call(newWorld({ member: { weekly_hours_override: null, exempt: true } }))).toEqual({ hasTimesheet: false, reason: "exempt" });
    expect(await call(newWorld({ teams: [{ is_guest: true }, { is_guest: true }] }))).toEqual({ hasTimesheet: false, reason: "guest" });
    expect(await call(newWorld({ settings: null }))).toEqual({ hasTimesheet: false, reason: "disabled" });
  });

  it("a guest in only some teams still has a timesheet", async () => {
    const result = await call(newWorld({ teams: [{ is_guest: true }, { is_guest: false }] }));
    expect(result.hasTimesheet).toBe(true);
  });

  it("a person with no active team is not treated as a guest", async () => {
    expect((await call(newWorld({ teams: [] }))).hasTimesheet).toBe(true);
  });

  it("no timesheet query writes anything for a disabled org", async () => {
    const world = newWorld({ settings: null });
    await call(world);
    expect(world.calls.some(sql => sql.includes("timesheets"))).toBe(false);
  });

  it("a part-time override replaces the settings target", async () => {
    const result = await call(newWorld({ member: { weekly_hours_override: "20.00", exempt: false } }));
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.requiredSeconds).toBe(20 * H);
  });

  it("reports logs, approved leave once, and pending leave separately", async () => {
    const world = newWorld({
      logs: [{ created_at: "2026-03-23T05:00:00Z", time_spent: 4 * H }, { created_at: "2026-03-24T05:00:00Z", time_spent: 2 * H }],
      leave: [
        // the same day booked in two teams
        { start_date: "2026-03-25", end_date: "2026-03-25", is_full_day: true, hours_off: null, status: "approved" },
        { start_date: "2026-03-25", end_date: "2026-03-25", is_full_day: true, hours_off: null, status: "approved" },
        { start_date: "2026-03-26", end_date: "2026-03-26", is_full_day: false, hours_off: "3.00", status: "pending" },
      ],
    });
    const result = await call(world);
    if (!result.hasTimesheet) throw new Error("expected a timesheet");
    expect(result.loggedSeconds).toBe(6 * H);
    expect(result.leaveSeconds).toBe(8 * H);
    expect(result.reportedSeconds).toBe(14 * H);
    expect(result.pendingLeave).toEqual([{ date: "2026-03-26", seconds: 3 * H }]);
  });

  it("reads leave as plain calendar days, filtered by the week's days", async () => {
    const world = newWorld({ timezone: "America/New_York" });
    await call(world);
    const sql = world.calls.find(text => text.includes("FROM member_time_off")) as string;
    expect(sql).toContain("mto.start_date::date::text AS start_date");
    expect(sql).toContain("mto.end_date::date >= $3::date");
    expect(sql).toContain("mto.start_date::date <= $4::date");
  });

  describe("approvedTotals", () => {
    const weekWithLeave = async (countTimeOff: boolean) => {
      const result = await call(
        newWorld({
          settings: { ...newWorld().settings, count_time_off: countTimeOff },
          logs: [{ created_at: "2026-03-23T05:00:00Z", time_spent: 8 * H }],
          leave: [{ start_date: "2026-03-25", end_date: "2026-03-25", is_full_day: true, hours_off: null, status: "approved" }],
        })
      );
      if (!result.hasTimesheet) throw new Error("expected a timesheet");
      return result;
    };

    it("keeps the stored figures and reads from them whether leave was counted", async () => {
      expect(approvedTotals(await weekWithLeave(false), { required_seconds: 40 * H, reported_seconds: 16 * H })).toEqual({
        requiredSeconds: 40 * H, reportedSeconds: 16 * H, availableSeconds: 24 * H, countTimeOff: true, leaveSeconds: 8 * H,
      });
      expect(approvedTotals(await weekWithLeave(true), { required_seconds: 32 * H, reported_seconds: 8 * H })).toEqual({
        requiredSeconds: 32 * H, reportedSeconds: 8 * H, availableSeconds: 24 * H, countTimeOff: false, leaveSeconds: 0,
      });
    });

    it("is null when nothing was stored", async () => {
      expect(approvedTotals(await weekWithLeave(true), { required_seconds: null, reported_seconds: null })).toBeNull();
    });
  });

  describe("approvals_enabled_at", () => {
    const enabledAt = "2026-03-25T04:00:00Z"; // inside the Saturday 21 March week in Colombo

    it("a week that ended before approvals were enabled counts as approved and creates no row", async () => {
      const world = newWorld({ settings: { ...newWorld().settings, approvals_enabled_at: enabledAt } });
      const result = await call(world, "2026-03-14");
      if (!result.hasTimesheet) throw new Error("expected a timesheet");
      expect(result.preApprovals).toBe(true);
      expect(result.timesheet).toBeNull();
      expect(world.rows.size).toBe(0);
    });

    it("the week containing the enable date is the first timesheet week", async () => {
      const world = newWorld({ settings: { ...newWorld().settings, approvals_enabled_at: enabledAt } });
      const result = await call(world, "2026-03-25");
      if (!result.hasTimesheet) throw new Error("expected a timesheet");
      expect(result.preApprovals).toBe(false);
      expect(result.timesheet?.status).toBe("open");
      expect(world.rows.size).toBe(1);
    });

    it("later weeks are normal", async () => {
      const world = newWorld({ settings: { ...newWorld().settings, approvals_enabled_at: enabledAt } });
      const result = await call(world, "2026-04-02");
      if (!result.hasTimesheet) throw new Error("expected a timesheet");
      expect(result.preApprovals).toBe(false);
    });
  });
});
