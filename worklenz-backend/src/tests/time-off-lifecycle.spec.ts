jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), sanitizePlainText: (s: string) => s }));
jest.mock("../services/time-off/time-off-notifications.service", () => ({
  notifyApproversOfRequest: jest.fn().mockResolvedValue(undefined),
  notifyMemberOnTheirBehalfForLeave: jest.fn().mockResolvedValue(undefined),
  publishTimeOffChange: jest.fn().mockResolvedValue(undefined),
  snapshotTimeOff: jest.fn().mockResolvedValue(null),
}));

import db from "../config/db";
import TimeOffController from "../controllers/schedule-v2/time-off-controller";
import { notifyApproversOfRequest } from "../services/time-off/time-off-notifications.service";

const query = db.query as jest.Mock;
const connect = (db as unknown as { connect: jest.Mock }).connect;
const notify = notifyApproversOfRequest as jest.Mock;

const owner = { id: "owner-user", owner_id: "owner-user", team_id: "team-1", owner: true, is_admin: false, name: "Olivia Owner" };
const admin = { id: "admin-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: true, name: "Adam Admin" };
const teamLead = { id: "lead-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: false, name: "Lena Lead" };
const member = { id: "member-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: false, name: "Mia Member" };

const ACTORS: Record<string, { member: string; role: string; admin: boolean }> = {
  "owner-user": { member: "owner-member", role: "Owner", admin: true },
  "admin-user": { member: "admin-member", role: "Admin", admin: true },
  "lead-user": { member: "lead-member", role: "Team Lead", admin: false },
  "member-user": { member: "member-member", role: "Member", admin: false },
};

interface World {
  /** The row `SELECT ... FROM member_time_off WHERE id = $1` returns. */
  entry: Record<string, unknown> | null;
  overlap: boolean;
  resolutions: boolean;
  /** Rows the UPDATE ... RETURNING gives back (empty = lost a race). */
  updateRows: Array<Record<string, unknown>>;
  memberInOrganization: boolean;
}

let world: World;

function setup(overrides: Partial<World> = {}) {
  // withTransaction runs on one connection; here it shares the same scripted query mock.
  connect.mockReset();
  connect.mockResolvedValue({ query: (...args: unknown[]) => query(...(args as [string])), release: jest.fn() });
  world = {
    entry: null,
    overlap: false,
    resolutions: false,
    updateRows: [{ id: "entry-1", status: "pending" }],
    memberInOrganization: true,
    ...overrides,
  };
  query.mockReset();
  query.mockImplementation(async (sql: string, params: any[] = []) => {
    if (sql.includes("FROM organizations")) return { rows: [{ id: "org-1" }] };
    if (sql.includes("AS actor_team_member_id")) {
      const actor = ACTORS[currentUserId];
      return {
        rows: [{ active_team: "team-1", actor_team_member_id: actor.member, role_name: actor.role, is_admin: actor.admin }],
      };
    }
    if (sql.includes("JOIN teams t")) return { rows: world.memberInOrganization ? [{}] : [] };
    // loadLeave(..., forUpdate): the lock an approver's cancel of an approved leave takes first.
    if (sql.includes("FROM member_time_off l")) {
      const e = world.entry as Record<string, any> | null;
      return { rows: e ? [{ ...e, organization_id: "org-1", revision: "2026-12-01T00:00:00.000000" }] : [] };
    }
    if (sql.includes("FROM time_off_task_resolutions")) return { rows: world.resolutions ? [{}] : [] };
    if (sql.includes("SELECT id FROM member_time_off")) return { rows: world.overlap ? [{ id: "other" }] : [] };
    if (sql.includes("FROM member_time_off WHERE id = $1")) return { rows: world.entry ? [world.entry] : [] };
    if (sql.includes("SELECT team_id FROM team_members")) return { rows: [{ team_id: "team-1" }] };
    if (sql.includes("INSERT INTO member_time_off")) return { rows: [{ id: "new-entry", status: params[10] }] };
    if (sql.includes("UPDATE member_time_off")) return { rows: world.updateRows };
    if (sql.includes("DELETE FROM member_time_off")) return { rows: [{ id: "entry-1" }] };
    return { rows: [] };
  });
}

let currentUserId = "member-user";
const as = (user: { id: string }) => {
  currentUserId = user.id;
  return user;
};

function response() {
  const res = { status: jest.fn(), send: jest.fn() };
  res.status.mockReturnValue(res);
  res.send.mockReturnValue(res);
  return res;
}

const sqlOf = (fragment: string) => query.mock.calls.find(([sql]) => String(sql).includes(fragment));
const ran = (fragment: string) => Boolean(sqlOf(fragment));

/** A pending request of `member-member`, 21-22 Dec. */
const pendingEntry = (overrides: Record<string, unknown> = {}) => ({
  id: "entry-1",
  team_member_id: "member-member",
  status: "pending",
  start_date: "2026-12-21",
  end_date: "2026-12-22",
  is_full_day: true,
  hours_off: null,
  ...overrides,
});

const createBody = (overrides: Record<string, unknown> = {}) => ({
  team_member_id: "member-member",
  start_date: "2026-12-21",
  end_date: "2026-12-22",
  ...overrides,
});

describe("time-off lifecycle", () => {
  beforeEach(() => {
    notify.mockClear();
    setup();
  });

  describe("create", () => {
    it("makes a member's own request pending and tells the Owners/Admins", async () => {
      const res = response();

      await TimeOffController.createTimeOff({ body: createBody(), user: as(member) } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(201);
      const [sql, params] = sqlOf("INSERT INTO member_time_off")!;
      expect(params[10]).toBe("pending");
      expect(sql).toContain("requested_by");
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org-1",
          teamId: "team-1",
          requesterUserId: "member-user",
          requesterName: "Mia Member",
          startDate: "2026-12-21",
          endDate: "2026-12-22",
        })
      );
    });

    it("also makes a team lead's own request pending", async () => {
      await TimeOffController.createTimeOff(
        { body: createBody({ team_member_id: "lead-member" }), user: as(teamLead) } as any,
        response() as any
      );

      expect(sqlOf("INSERT INTO member_time_off")![1][10]).toBe("pending");
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["an admin for a member", admin, "member-member"],
      ["an admin for themselves", admin, "admin-member"],
      ["an owner for a member", owner, "member-member"],
      ["an owner for themselves", owner, "owner-member"],
    ])("approves at once when created by %s, with no request notification", async (_label, user, target) => {
      const res = response();

      await TimeOffController.createTimeOff({ body: createBody({ team_member_id: target }), user: as(user) } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(201);
      const [sql, params] = sqlOf("INSERT INTO member_time_off")!;
      expect(params[10]).toBe("approved");
      expect(params[5]).toBe(user.id); // created_by, which also becomes requested_by and decided_by
      expect(sql).toContain("CASE WHEN $11::VARCHAR = 'approved' THEN $6::UUID END");
      expect(notify).not.toHaveBeenCalled();
    });

    it("refuses a request for someone else from a non-approver", async () => {
      for (const user of [member, teamLead]) {
        setup();
        const res = response();

        await TimeOffController.createTimeOff({ body: createBody({ team_member_id: "other-member" }), user: as(user) } as any, res as any);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(ran("INSERT INTO member_time_off")).toBe(false);
      }
    });

    it("refuses a member outside the organization even for an admin", async () => {
      setup({ memberInOrganization: false });
      const res = response();

      await TimeOffController.createTimeOff({ body: createBody({ team_member_id: "outsider" }), user: as(admin) } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(ran("INSERT INTO member_time_off")).toBe(false);
    });

    it("accepts a one-day entry (equal dates) and rejects an end before the start", async () => {
      const oneDay = response();
      await TimeOffController.createTimeOff(
        { body: createBody({ start_date: "2026-12-21", end_date: "2026-12-21" }), user: as(member) } as any,
        oneDay as any
      );
      expect(oneDay.status).toHaveBeenCalledWith(201);

      const backwards = response();
      await TimeOffController.createTimeOff(
        { body: createBody({ start_date: "2026-12-22", end_date: "2026-12-21" }), user: as(member) } as any,
        backwards as any
      );
      expect(backwards.status).toHaveBeenCalledWith(400);
      expect(backwards.send.mock.calls[0][0].message).toBe("End date must be on or after start date");
    });

    it.each(["not-a-date", "2026-13-40", "2026-02-30", 20261221])("rejects the date %p", async bad => {
      const res = response();

      await TimeOffController.createTimeOff({ body: createBody({ start_date: bad }), user: as(member) } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(ran("INSERT INTO member_time_off")).toBe(false);
    });

    it("blocks an overlap with a pending or approved entry, and ignores rejected and cancelled ones", async () => {
      setup({ overlap: true });
      const res = response();

      await TimeOffController.createTimeOff({ body: createBody(), user: as(member) } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(ran("INSERT INTO member_time_off")).toBe(false);
      const [overlapSql, overlapParams] = sqlOf("SELECT id FROM member_time_off")!;
      expect(overlapSql).toContain("status IN ('pending', 'approved')");
      expect(overlapSql).not.toContain("rejected");
      expect(overlapSql).not.toContain("cancelled");
      expect(overlapParams).toEqual(["member-member", "2026-12-21", "2026-12-22"]);
    });
  });

  describe("update", () => {
    const update = (user: { id: string }, body: Record<string, unknown>, entry = pendingEntry(), extra: Partial<World> = {}) => {
      setup({ entry, ...extra });
      const res = response();
      return TimeOffController.updateTimeOff({ params: { id: "entry-1" }, body, user: as(user) } as any, res as any).then(() => res);
    };

    it("lets a member change their own pending request, keeping it pending", async () => {
      const res = await update(member, { reason: "Family trip" });

      expect(res.status).toHaveBeenCalledWith(200);
      const [sql, params] = sqlOf("UPDATE member_time_off")!;
      expect(sql).not.toMatch(/SET[^]*\bstatus\s*=\s*'/);
      expect(sql).toContain("WHERE id = $2 AND status = $3");
      expect(params).toEqual(["Family trip", "entry-1", "pending"]);
    });

    it("refuses a member changing an approved request", async () => {
      const res = await update(member, { reason: "x" }, pendingEntry({ status: "approved" }));

      expect(res.status).toHaveBeenCalledWith(403);
      expect(ran("UPDATE member_time_off")).toBe(false);
    });

    it("refuses a member or team lead changing someone else's pending request", async () => {
      for (const user of [teamLead, { ...member, id: "member-user" }]) {
        const res = await update(user, { reason: "x" }, pendingEntry({ team_member_id: "someone-else" }));

        expect(res.status).toHaveBeenCalledWith(403);
        expect(ran("UPDATE member_time_off")).toBe(false);
      }
    });

    it("lets an admin change an approved entry and leaves it approved", async () => {
      const res = await update(admin, { reason: "moved" }, pendingEntry({ status: "approved" }), {
        updateRows: [{ id: "entry-1", status: "approved" }],
      });

      expect(res.status).toHaveBeenCalledWith(200);
      const [sql, params] = sqlOf("UPDATE member_time_off")!;
      expect(sql).not.toMatch(/SET[^]*\bstatus\s*=\s*'/);
      expect(params[params.length - 1]).toBe("approved");
    });

    it.each(["rejected", "cancelled"])("treats a %s entry as final, even for an admin", async status => {
      const res = await update(admin, { reason: "x" }, pendingEntry({ status }));

      expect(res.status).toHaveBeenCalledWith(409);
      expect(ran("UPDATE member_time_off")).toBe(false);
    });

    it("checks overlap on update, excluding the entry itself", async () => {
      const res = await update(member, { end_date: "2026-12-30" }, pendingEntry(), { overlap: true });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(ran("UPDATE member_time_off")).toBe(false);
      const [sql, params] = sqlOf("SELECT id FROM member_time_off")!;
      expect(sql).toContain("id <> $4");
      expect(params).toEqual(["member-member", "2026-12-21", "2026-12-30", "entry-1"]);
    });

    it("validates the resulting range when only one date is sent", async () => {
      const res = await update(member, { end_date: "2026-12-10" });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.send.mock.calls[0][0].message).toBe("End date must be on or after start date");
      expect(ran("UPDATE member_time_off")).toBe(false);
    });

    it("clears hours_off when an entry becomes a full day", async () => {
      const res = await update(member, { is_full_day: true }, pendingEntry({ is_full_day: false, hours_off: "4.00" }));

      expect(res.status).toHaveBeenCalledWith(200);
      expect(sqlOf("UPDATE member_time_off")![0]).toContain("hours_off = NULL");
    });

    it("needs hours when an entry becomes partial-day", async () => {
      const res = await update(member, { is_full_day: false });

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it("answers 409 when a decision landed while the member was editing", async () => {
      const res = await update(member, { reason: "late edit" }, pendingEntry(), { updateRows: [] });

      expect(res.status).toHaveBeenCalledWith(409);
    });

    it("answers 404 for an unknown entry", async () => {
      setup({ entry: null });
      const res = response();

      await TimeOffController.updateTimeOff({ params: { id: "nope" }, body: {}, user: as(admin) } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  describe("cancel", () => {
    const cancel = (user: { id: string }, entry = pendingEntry(), body: Record<string, unknown> = {}, extra: Partial<World> = {}) => {
      setup({ entry, updateRows: [{ id: "entry-1", status: "cancelled" }], ...extra });
      const res = response();
      return TimeOffController.cancelTimeOff({ params: { id: "entry-1" }, body, user: as(user) } as any, res as any).then(() => res);
    };

    it("lets a member withdraw their own pending request without recording a decision", async () => {
      const res = await cancel(member);

      expect(res.status).toHaveBeenCalledWith(200);
      const [sql, params] = sqlOf("UPDATE member_time_off")!;
      expect(sql).toContain("SET status = 'cancelled'");
      expect(params).toEqual(["entry-1", "pending", false, "member-user", null]);
    });

    it("refuses a member cancelling their own approved leave", async () => {
      const res = await cancel(member, pendingEntry({ status: "approved" }));

      expect(res.status).toHaveBeenCalledWith(403);
      expect(ran("UPDATE member_time_off")).toBe(false);
    });

    it("refuses a member or team lead cancelling someone else's request", async () => {
      for (const user of [member, teamLead]) {
        const res = await cancel(user, pendingEntry({ team_member_id: "someone-else" }));

        expect(res.status).toHaveBeenCalledWith(403);
        expect(ran("UPDATE member_time_off")).toBe(false);
      }
    });

    it("lets an admin cancel an approved leave and records the decision and note", async () => {
      const res = await cancel(admin, pendingEntry({ status: "approved" }), { note: "  plans changed " });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(sqlOf("UPDATE member_time_off")![1]).toEqual(["entry-1", "approved", true, "admin-user", "plans changed"]);
    });

    it.each(["rejected", "cancelled"])("answers 409 for an entry that is already %s", async status => {
      const res = await cancel(admin, pendingEntry({ status }));

      expect(res.status).toHaveBeenCalledWith(409);
    });

    it("rejects a note longer than 500 characters", async () => {
      const res = await cancel(admin, pendingEntry(), { note: "x".repeat(501) });

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it("answers 409 when the status changed meanwhile", async () => {
      const res = await cancel(member, pendingEntry(), {}, { updateRows: [] });

      expect(res.status).toHaveBeenCalledWith(409);
    });
  });

  describe("delete", () => {
    const remove = (user: { id: string }, extra: Partial<World> = {}) => {
      setup({ entry: pendingEntry(), ...extra });
      const res = response();
      return TimeOffController.deleteTimeOff({ params: { id: "entry-1" }, user: as(user) } as any, res as any).then(() => res);
    };

    it("is for Owner and Admin only: a member or team lead cancels instead", async () => {
      for (const user of [member, teamLead]) {
        const res = await remove(user);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(ran("DELETE FROM member_time_off")).toBe(false);
      }
    });

    it("lets an admin delete an entry that has no resolved tasks", async () => {
      const res = await remove(admin);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(ran("DELETE FROM member_time_off")).toBe(true);
    });

    it("keeps an entry whose tasks were resolved: cancel it instead", async () => {
      const res = await remove(owner, { resolutions: true });

      expect(res.status).toHaveBeenCalledWith(409);
      expect(ran("DELETE FROM member_time_off")).toBe(false);
    });
  });

  describe("list", () => {
    const list = async (queryString: Record<string, string>, user: { id: string } = admin) => {
      setup();
      const res = response();
      await TimeOffController.getTimeOff({ query: queryString, user: as(user) } as any, res as any);
      return res;
    };
    const listSql = () => String(query.mock.calls[query.mock.calls.length - 1][0]);
    const listParams = () => query.mock.calls[query.mock.calls.length - 1][1];

    it("returns approved rows only unless asked otherwise", async () => {
      await list({});

      expect(listSql()).toContain("mto.status = ANY($2::text[])");
      expect(listParams()[1]).toEqual(["approved"]);
    });

    it.each([
      ["all", ["pending", "approved", "rejected", "cancelled"]],
      ["pending", ["pending"]],
      ["pending, approved", ["pending", "approved"]],
    ])("honours status=%s", async (status, expected) => {
      await list({ status });

      expect(listSql()).toContain("mto.status = ANY($2::text[])");
      expect(listParams()[1]).toEqual(expected);
    });

    it.each(["bogus", "approved') OR 1=1 --", "pending,,bogus"])("rejects the status %p and never builds SQL from it", async status => {
      const res = await list({ status });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(ran("FROM member_time_off mto")).toBe(false);
    });

    it("returns the lifecycle fields and flags pending requests whose start has passed", async () => {
      await list({ status: "all" });

      const sql = listSql();
      for (const field of ["mto.status", "mto.requested_by", "mto.decided_by", "mto.decided_at", "mto.decision_note", "requested_by_name", "decided_by_name"]) {
        expect(sql).toContain(field);
      }
      expect(sql).toContain("(mto.status = 'pending' AND mto.start_date::DATE < CURRENT_DATE) AS is_overdue");
    });

    it("shows a member only their own rows whatever the status filter", async () => {
      await list({ status: "all" }, member);

      const [sql, params] = query.mock.calls[query.mock.calls.length - 1];
      expect(sql).toContain("AND mto.team_member_id = $3");
      expect(params).toEqual(["org-1", ["pending", "approved", "rejected", "cancelled"], "member-member"]);
    });
  });
});
