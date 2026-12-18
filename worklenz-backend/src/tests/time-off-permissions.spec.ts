jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));

import db from "../config/db";
import TimeOffController from "../controllers/schedule-v2/time-off-controller";

const query = db.query as jest.Mock;

const admin = { id: "admin-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: true };

/** Answers each query the controller makes, with the target member inside or outside the org. */
function mockDb({ memberInOrganization }: { memberInOrganization: boolean }) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM organizations")) return { rows: [{ id: "org-1" }] };
    if (sql.includes("AS actor_team_member_id")) {
      return {
        rows: [{ active_team: "team-1", actor_team_member_id: "admin-member", role_name: "Admin", is_admin: true }],
      };
    }
    if (sql.includes("JOIN teams t")) return { rows: memberInOrganization ? [{}] : [] };
    if (sql.includes("FROM member_time_off WHERE id = $1")) {
      return { rows: [{ id: "entry-1", team_member_id: "target-member", status: "pending" }] };
    }
    if (sql.includes("DELETE FROM member_time_off")) return { rows: [{ id: "entry-1" }] };
    return { rows: [] };
  });
}

function response() {
  const res = { status: jest.fn(), send: jest.fn() };
  res.status.mockReturnValue(res);
  res.send.mockReturnValue(res);
  return res;
}

const ran = (fragment: string) => query.mock.calls.some(([sql]) => String(sql).includes(fragment));

describe("time-off permissions", () => {
  beforeEach(() => query.mockReset());

  it("refuses to delete an entry belonging to another organization", async () => {
    mockDb({ memberInOrganization: false });
    const res = response();

    await TimeOffController.deleteTimeOff({ params: { id: "entry-1" }, user: admin } as any, res as any);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(ran("DELETE FROM member_time_off")).toBe(false);
  });

  it("refuses to update an entry belonging to another organization", async () => {
    mockDb({ memberInOrganization: false });
    const res = response();

    await TimeOffController.updateTimeOff(
      { params: { id: "entry-1" }, body: { reason: "changed" }, user: admin } as any,
      res as any
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(ran("UPDATE member_time_off")).toBe(false);
  });

  it("lets an admin delete an entry in their own organization", async () => {
    mockDb({ memberInOrganization: true });
    const res = response();

    await TimeOffController.deleteTimeOff({ params: { id: "entry-1" }, user: admin } as any, res as any);

    expect(res.status).toHaveBeenCalledWith(200);
  });

  describe("visibility: only Owner/Admin see other people's time off", () => {
    const teamLead = { id: "lead-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: false };
    const member = { id: "member-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: false };
    const owner = { id: "owner-user", owner_id: "owner-user", team_id: "team-1", owner: true, is_admin: false };

    /** The caller's own team member row, with its role. `memberInOrganization` answers the org check. */
    function mockActor(roleName: string, actorMemberId: string, isAdminRole = false, memberInOrganization = true) {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM organizations")) return { rows: [{ id: "org-1" }] };
        if (sql.includes("AS actor_team_member_id")) {
          return {
            rows: [{ active_team: "team-1", actor_team_member_id: actorMemberId, role_name: roleName, is_admin: isAdminRole }],
          };
        }
        if (sql.includes("JOIN teams t")) return { rows: memberInOrganization ? [{}] : [] };
        return { rows: [] };
      });
    }

    const lastListQuery = () => query.mock.calls[query.mock.calls.length - 1];

    it("limits a team lead's list to their own rows, not their managed members", async () => {
      mockActor("Team Lead", "lead-member");

      await TimeOffController.getTimeOff({ query: {}, user: teamLead } as any, response() as any);

      const [sql, params] = lastListQuery();
      expect(sql).toContain("AND mto.team_member_id = $3");
      expect(sql).not.toContain("team_lead_managed_members");
      expect(params).toEqual(["org-1", ["approved"], "lead-member"]);
      expect(ran("team_lead_managed_members")).toBe(false);
    });

    it("does not let a Team Lead through on the session is_admin flag (roles.admin_role is TRUE for Team Leads)", async () => {
      mockActor("Team Lead", "lead-member", false);

      await TimeOffController.getTimeOff(
        { query: {}, user: { ...teamLead, is_admin: true } } as any,
        response() as any
      );

      const [sql, params] = lastListQuery();
      expect(sql).toContain("AND mto.team_member_id = $3");
      expect(params).toEqual(["org-1", ["approved"], "lead-member"]);
    });

    it("limits a member's list to their own rows", async () => {
      mockActor("Member", "member-1");

      await TimeOffController.getTimeOff({ query: {}, user: member } as any, response() as any);

      expect(lastListQuery()[1]).toEqual(["org-1", ["approved"], "member-1"]);
    });

    it("lets an owner and an admin list everyone in the organization", async () => {
      mockActor("Owner", "owner-member");
      await TimeOffController.getTimeOff({ query: {}, user: owner } as any, response() as any);
      expect(lastListQuery()[0]).not.toContain("AND mto.team_member_id");
      expect(lastListQuery()[1]).toEqual(["org-1", ["approved"]]);

      query.mockReset();
      mockActor("Admin", "admin-member", true);
      await TimeOffController.getTimeOff({ query: {}, user: admin } as any, response() as any);
      expect(lastListQuery()[0]).not.toContain("AND mto.team_member_id");
      expect(lastListQuery()[1]).toEqual(["org-1", ["approved"]]);
    });

    it("treats a role with admin_role as an approver even when the session flag is missing", async () => {
      mockActor("Admin", "admin-member", true);

      await TimeOffController.getTimeOff({ query: {}, user: member } as any, response() as any);

      expect(lastListQuery()[1]).toEqual(["org-1", ["approved"]]);
    });

    it("refuses a team lead who asks for a managed member's time off", async () => {
      mockActor("Team Lead", "lead-member");
      const res = response();

      await TimeOffController.getTimeOff({ query: { teamMemberId: "report-member" }, user: teamLead } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(ran("FROM member_time_off mto")).toBe(false);
      expect(ran("team_lead_managed_members")).toBe(false);
    });

    it("lets a member ask for their own time off by id", async () => {
      mockActor("Member", "member-1");
      const res = response();

      await TimeOffController.getTimeOff({ query: { teamMemberId: "member-1" }, user: member } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(lastListQuery()[1]).toEqual(["org-1", ["approved"], "member-1"]);
    });

    it("refuses an admin who asks for a member of another organization", async () => {
      mockActor("Admin", "admin-member", true, false);
      const res = response();

      await TimeOffController.getTimeOff({ query: { teamMemberId: "outsider" }, user: admin } as any, res as any);

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it("lets a team lead create time off for themselves but not for a managed member", async () => {
      mockActor("Team Lead", "lead-member");
      const body = { start_date: "2026-12-21", end_date: "2026-12-22" };

      const own = response();
      await TimeOffController.createTimeOff({ body: { ...body, team_member_id: "lead-member" }, user: teamLead } as any, own as any);
      expect(own.status).not.toHaveBeenCalledWith(403);

      const other = response();
      await TimeOffController.createTimeOff({ body: { ...body, team_member_id: "report-member" }, user: teamLead } as any, other as any);
      expect(other.status).toHaveBeenCalledWith(403);
    });

    it("applies the same scoping to the (deprecated) summary and counts approved rows only", async () => {
      mockActor("Team Lead", "lead-member");

      await TimeOffController.getTimeOffSummary(
        { query: { startDate: "2026-12-01", endDate: "2026-12-31" }, user: teamLead } as any,
        response() as any
      );

      const [sql, params] = lastListQuery();
      expect(sql).toContain("tm.id = $4::UUID");
      expect(sql).toContain("mto.status = 'approved'");
      expect(params).toEqual(["org-1", "2026-12-01", "2026-12-31", "lead-member"]);
      expect(ran("team_lead_managed_members")).toBe(false);
    });
  });

  it("limits the list to the active team when asked", async () => {
    mockDb({ memberInOrganization: true });

    await TimeOffController.getTimeOff({ query: { activeTeamOnly: "true" }, user: admin } as any, response() as any);

    const [sql, params] = query.mock.calls[query.mock.calls.length - 1];
    expect(sql).toContain("tm.team_id = $3");
    expect(params).toEqual(["org-1", ["approved"], "team-1"]);
  });
});
