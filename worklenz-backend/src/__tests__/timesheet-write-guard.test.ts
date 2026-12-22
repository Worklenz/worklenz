jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import {
  assertWeekEditable,
  createWeekGuard,
  hasRunningTimerInWeek,
  recordLogsDeleted,
  TimesheetLockedError,
} from "../services/timesheets/write-guard.service";
import { Queryable } from "../services/timesheets/timesheet-settings.service";

interface World {
  settings: Record<string, unknown> | null;
  member: Record<string, unknown> | null;
  teams: Array<{ is_guest: boolean }>;
  rows: Array<{ week_start: string; status: string; period_start: string; period_end: string }>;
  runningTimer: boolean;
  calls: string[];
}

const enabled = { enabled: true, approvals_enabled_at: null, week_start_day: 6, weekly_hours: null, count_time_off: true, strict_submit: false, lock_approved: true };

const world = (overrides: Partial<World> = {}): World => ({
  settings: enabled,
  member: null,
  teams: [{ is_guest: false }],
  rows: [{ week_start: "2026-03-21", status: "submitted", period_start: "2026-03-21T00:00:00Z", period_end: "2026-03-28T00:00:00Z" }],
  runningTimer: false,
  calls: [],
  ...overrides,
});

const fakeDb = (w: World): Queryable => ({
  async query(text: string, params: unknown[] = []) {
    w.calls.push(text);
    if (text.includes("JOIN timesheet_settings ts ON")) {
      return { rows: w.settings && w.settings.enabled ? [{ organization_id: "org-1" }] : [] };
    }
    if (text.includes("FROM timesheet_settings")) return { rows: w.settings ? [w.settings] : [] };
    if (text.includes("FROM timesheet_member_settings")) return { rows: w.member ? [w.member] : [] };
    if (text.includes("FROM team_members tm")) {
      return { rows: [{ active_teams: w.teams.length, guest_teams: w.teams.filter(t => t.is_guest).length }] };
    }
    if (text.includes("FOR SHARE")) {
      const at = Date.parse(String(params[2]));
      return { rows: w.rows.filter(r => at >= Date.parse(r.period_start) && at < Date.parse(r.period_end)) };
    }
    if (text.includes("SELECT period_start, period_end FROM timesheets")) {
      const row = w.rows.find(r => r.week_start === params[2]);
      return { rows: row ? [row] : [] };
    }
    if (text.includes("FROM task_timers")) return { rows: [{ running: w.runningTimer }] };
    if (text.includes("INSERT INTO timesheet_events")) return { rows: [{ id: "event-1" }, { id: "event-2" }] };
    throw new Error(`Unexpected query: ${text}`);
  },
});

const IN_WEEK = "2026-03-24T10:00:00Z";
const OUTSIDE = "2026-04-02T10:00:00Z";
const check = (w: World, instant = IN_WEEK) => assertWeekEditable("user-1", "org-1", instant, fakeDb(w));

describe("assertWeekEditable", () => {
  it("throws 409 TIMESHEET_LOCKED with weekStart and status for a submitted week", async () => {
    const error = await check(world()).catch(e => e);
    expect(error).toBeInstanceOf(TimesheetLockedError);
    expect(error.statusCode).toBe(409);
    expect(error.toBody()).toEqual({ code: "TIMESHEET_LOCKED", weekStart: "2026-03-21", status: "submitted" });
  });

  it("an approved week is locked while lock_approved is on, editable when it is off", async () => {
    const approved = world({ rows: [{ ...world().rows[0], status: "approved" }] });
    await expect(check(approved)).rejects.toMatchObject({ timesheetStatus: "approved" });
    approved.settings = { ...enabled, lock_approved: false };
    await expect(check(approved)).resolves.toBeUndefined();
  });

  it("open and rejected weeks, and weeks with no row, are editable", async () => {
    await expect(check(world({ rows: [{ ...world().rows[0], status: "open" }] }))).resolves.toBeUndefined();
    await expect(check(world({ rows: [{ ...world().rows[0], status: "rejected" }] }))).resolves.toBeUndefined();
    await expect(check(world({ rows: [] }))).resolves.toBeUndefined();
    await expect(check(world(), OUTSIDE)).resolves.toBeUndefined();
  });

  it("is read only: it never inserts or updates", async () => {
    const w = world();
    await check(w).catch(() => undefined);
    await check(world({ rows: [] }));
    expect(w.calls.some(sql => /INSERT|UPDATE|DELETE/i.test(sql))).toBe(false);
  });

  it("exempt members and guests are never locked", async () => {
    await expect(check(world({ member: { weekly_hours_override: null, exempt: true } }))).resolves.toBeUndefined();
    await expect(check(world({ teams: [{ is_guest: true }] }))).resolves.toBeUndefined();
  });

  it("feature off (no settings row, or enabled = false) runs no timesheet query", async () => {
    for (const settings of [null, { ...enabled, enabled: false }]) {
      const w = world({ settings });
      await expect(check(w)).resolves.toBeUndefined();
      expect(w.calls.filter(sql => /FROM timesheets|FOR SHARE|timesheet_member_settings/.test(sql))).toEqual([]);
    }
  });

  it("does not swallow errors: a failing read propagates", async () => {
    const broken: Queryable = { query: async () => { throw new Error("db down"); } };
    await expect(assertWeekEditable("user-1", "org-1", IN_WEEK, broken)).rejects.toThrow("db down");
  });
});

describe("createWeekGuard", () => {
  it("is inactive, with a single query, when approvals are off", async () => {
    const w = world({ settings: null });
    const guard = await createWeekGuard(fakeDb(w), "team-1");
    await guard.assertEditable("user-1", [IN_WEEK, OUTSIDE]);
    expect(guard.active).toBe(false);
    expect(w.calls).toHaveLength(1);
  });

  it("is inactive without a team", async () => {
    const w = world();
    expect((await createWeekGuard(fakeDb(w), undefined)).active).toBe(false);
    expect(w.calls).toHaveLength(0);
  });

  it("checks every instant: the old date and the new date of a moved log", async () => {
    const guard = await createWeekGuard(fakeDb(world()), "team-1");
    expect(guard.active).toBe(true);
    await expect(guard.assertEditable("user-1", [OUTSIDE, IN_WEEK])).rejects.toBeInstanceOf(TimesheetLockedError);
    await expect(guard.assertEditable("user-1", [IN_WEEK, OUTSIDE])).rejects.toBeInstanceOf(TimesheetLockedError);
    await expect(guard.assertEditable("user-1", [OUTSIDE, null, undefined])).resolves.toBeUndefined();
  });
});

describe("hasRunningTimerInWeek", () => {
  it("is true when a timer started in the week is running", async () => {
    expect(await hasRunningTimerInWeek("user-1", "org-1", "2026-03-21", fakeDb(world({ runningTimer: true })))).toBe(true);
  });

  it("is false when no timer is running there", async () => {
    expect(await hasRunningTimerInWeek("user-1", "org-1", "2026-03-21", fakeDb(world({ runningTimer: false })))).toBe(false);
  });

  it("uses the saved period when the row exists", async () => {
    const queries: unknown[][] = [];
    const db = fakeDb(world());
    const spy: Queryable = {
      query: async (text, params) => {
        if (text.includes("FROM task_timers")) queries.push(params ?? []);
        return db.query(text, params);
      },
    };
    await hasRunningTimerInWeek("user-1", "org-1", "2026-03-21", spy);
    expect((queries[0][2] as Date).toISOString()).toBe("2026-03-21T00:00:00.000Z");
    expect((queries[0][3] as Date).toISOString()).toBe("2026-03-28T00:00:00.000Z");
  });
});

describe("recordLogsDeleted", () => {
  it("writes one logs_deleted event per affected submitted or approved timesheet", async () => {
    const sqls: string[] = [];
    const params: unknown[][] = [];
    const db: Queryable = {
      query: async (text, p) => {
        sqls.push(text);
        params.push(p ?? []);
        return { rows: [{ id: "e1" }, { id: "e2" }] };
      },
    };
    const count = await recordLogsDeleted(db, "p.id = $1", ["project-1"], "actor-1");
    expect(count).toBe(2);
    expect(sqls[0]).toContain("'logs_deleted'");
    expect(sqls[0]).toContain("ts.status IN ('submitted', 'approved')");
    expect(sqls[0]).toContain("$2::uuid");
    expect(params[0]).toEqual(["project-1", "actor-1"]);
  });
});
