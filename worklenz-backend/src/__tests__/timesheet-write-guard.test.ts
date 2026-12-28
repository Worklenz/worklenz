jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import {
  assertWeekEditable,
  createWeekGuard,
  hasRunningTimerInWeek,
  findLogsToDelete,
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
  timezone: string | null;
  calls: string[];
}

const enabled = { enabled: true, approvals_enabled_at: null, week_start_day: 6, weekly_hours: null, count_time_off: true, strict_submit: false, lock_approved: true };

const world = (overrides: Partial<World> = {}): World => ({
  settings: enabled,
  member: null,
  teams: [{ is_guest: false }],
  rows: [{ week_start: "2026-03-21", status: "submitted", period_start: "2026-03-21T00:00:00Z", period_end: "2026-03-28T00:00:00Z" }],
  runningTimer: false,
  timezone: "UTC",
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
    if (text.includes("FROM users u")) return { rows: [{ timezone: w.timezone }] };
    if (text.includes("SELECT name FROM users")) return { rows: [{ name: "Mia Member" }] };
    if (text.includes("INSERT INTO timesheets")) {
      // ON CONFLICT DO NOTHING: only the first insert for a week creates it
      const weekStart = String(params[2]);
      if (!w.rows.some(r => r.week_start === weekStart)) {
        w.rows.push({ week_start: weekStart, status: "open", period_start: new Date(params[4] as Date).toISOString(), period_end: new Date(params[5] as Date).toISOString() });
      }
      return { rows: [] };
    }
    if (text.includes("SELECT id, status, version")) {
      const row = w.rows.find(r => r.week_start === String(params[2]));
      return { rows: row ? [{ id: "ts-x", version: 1, submitted_at: null, decided_at: null, timezone: "UTC", ...row }] : [] };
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
    // Was the locked week ever submitted? Asked only for a week before the window.
    if (text.includes("JOIN timesheet_events")) return { rows: [] };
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
    expect(error.toBody()).toEqual({
      code: "TIMESHEET_LOCKED", weekStart: "2026-03-21", status: "submitted",
      ownerId: "user-1", ownerName: "Mia Member", openable: false,
    });
  });

  it("an approved week is locked while lock_approved is on, editable when it is off", async () => {
    const approved = world({ rows: [{ ...world().rows[0], status: "approved" }] });
    await expect(check(approved)).rejects.toMatchObject({ timesheetStatus: "approved" });
    approved.settings = { ...enabled, lock_approved: false };
    await expect(check(approved)).resolves.toBeUndefined();
  });

  it("open and rejected weeks are editable", async () => {
    await expect(check(world({ rows: [{ ...world().rows[0], status: "open" }] }))).resolves.toBeUndefined();
    await expect(check(world({ rows: [{ ...world().rows[0], status: "rejected" }] }))).resolves.toBeUndefined();
  });

  it("a locked or existing week is only read: nothing is inserted or updated", async () => {
    const locked = world();
    await check(locked).catch(() => undefined);
    const open = world({ rows: [{ ...world().rows[0], status: "open" }] });
    await check(open);
    for (const w of [locked, open]) expect(w.calls.some(sql => /INSERT|UPDATE|DELETE/i.test(sql))).toBe(false);
  });

  describe("a week with no timesheet row yet", () => {
    it("gets-or-creates the open row (week_start_day 6, member timezone) and then share-locks it", async () => {
      const w = world({ rows: [], timezone: "Asia/Colombo" });
      await expect(check(w)).resolves.toBeUndefined();
      expect(w.rows).toHaveLength(1);
      expect(w.rows[0]).toMatchObject({ week_start: "2026-03-21", status: "open" });
      // created with the member's zone: Saturday 00:00 in Colombo
      expect(w.rows[0].period_start).toBe("2026-03-20T18:30:00.000Z");
      const insert = w.calls.findIndex(sql => sql.includes("INSERT INTO timesheets"));
      const shares = w.calls.map((sql, i) => (sql.includes("FOR SHARE") ? i : -1)).filter(i => i >= 0);
      expect(shares[0]).toBeLessThan(insert);
      expect(shares[shares.length - 1]).toBeGreaterThan(insert);
      expect(w.calls[insert]).toContain("ON CONFLICT");
    });

    it("a second check reuses the row (no duplicate insert)", async () => {
      const w = world({ rows: [] });
      const db = fakeDb(w);
      await assertWeekEditable("user-1", "org-1", IN_WEEK, db);
      await assertWeekEditable("user-1", "org-1", IN_WEEK, db);
      expect(w.rows).toHaveLength(1);
      expect(w.calls.filter(sql => sql.includes("INSERT INTO timesheets"))).toHaveLength(1);
    });

    it("a row that turns out submitted after the insert (lost race) makes the write 409", async () => {
      const w = world({ rows: [] });
      const db = fakeDb(w);
      const original = db.query.bind(db);
      db.query = async (text, params) => {
        // the concurrent submit created and submitted the row first
        if (text.includes("INSERT INTO timesheets")) {
          w.rows.push({ week_start: "2026-03-21", status: "submitted", period_start: "2026-03-21T00:00:00Z", period_end: "2026-03-28T00:00:00Z" });
          return { rows: [] };
        }
        return original(text, params);
      };
      await expect(assertWeekEditable("user-1", "org-1", IN_WEEK, db)).rejects.toBeInstanceOf(TimesheetLockedError);
    });

    it("creates nothing for an exempt member, a guest, or a week that ended before approvals were enabled", async () => {
      const exempt = world({ rows: [], member: { weekly_hours_override: null, exempt: true } });
      const guest = world({ rows: [], teams: [{ is_guest: true }] });
      const preEnable = world({ rows: [], settings: { ...enabled, approvals_enabled_at: "2026-06-01T00:00:00Z" } });
      for (const w of [exempt, guest, preEnable]) {
        await expect(check(w)).resolves.toBeUndefined();
        expect(w.rows).toHaveLength(0);
        expect(w.calls.some(sql => sql.includes("INSERT INTO timesheets"))).toBe(false);
      }
    });

    it("the week containing the enable date does get a row", async () => {
      const w = world({ rows: [], settings: { ...enabled, approvals_enabled_at: "2026-03-25T00:00:00Z" } });
      await check(w);
      expect(w.rows).toHaveLength(1);
    });

    it("creates nothing when approvals are off", async () => {
      const w = world({ rows: [], settings: null });
      await check(w);
      expect(w.rows).toHaveLength(0);
      expect(w.calls.some(sql => sql.includes("INSERT INTO timesheets"))).toBe(false);
    });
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

describe("cascade delete events: count before, write after", () => {
  it("findLogsToDelete only reads and groups by submitted or approved timesheet", async () => {
    const sqls: string[] = [];
    const db: Queryable = {
      query: async text => {
        sqls.push(text);
        return { rows: [{ timesheet_id: "ts-1", logs: 2, seconds: "10800" }] };
      },
    };
    const plan = await findLogsToDelete(db, "p.id = $1", ["project-1"]);
    expect(plan).toEqual([{ timesheetId: "ts-1", logs: 2, seconds: 10800 }]);
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toMatch(/^\s*SELECT/);
    expect(sqls[0]).toContain("ts.status IN ('submitted', 'approved')");
    expect(sqls[0]).not.toMatch(/INSERT|DELETE|UPDATE/);
  });

  it("recordLogsDeleted writes one logs_deleted event per planned timesheet, with the counts", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const db: Queryable = { query: async (sql, params = []) => { calls.push({ sql, params }); return { rows: [] }; } };
    const written = await recordLogsDeleted(db, [{ timesheetId: "ts-1", logs: 2, seconds: 10800 }, { timesheetId: "ts-2", logs: 1, seconds: 60 }], "actor-1");
    expect(written).toBe(2);
    expect(calls[0].sql).toContain("'logs_deleted'");
    expect(calls[0].params).toEqual(["ts-1", "actor-1", "2 time log(s), 10800 seconds, deleted with their task or project"]);
  });

  it("an empty plan (approvals off, or nothing affected) runs no query", async () => {
    const query = jest.fn();
    expect(await recordLogsDeleted({ query } as unknown as Queryable, [], "actor-1")).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });
});
