jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));

import db from "../config/db";
import TimeOffController from "../controllers/schedule-v2/time-off-controller";

const query = db.query as jest.Mock;

const admin = { id: "admin-user", owner_id: "owner-user", owner: false, is_admin: true };

/** Answers each query the controller makes, with the target member inside or outside the org. */
function mockDb({ memberInOrganization }: { memberInOrganization: boolean }) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM organizations")) return { rows: [{ id: "org-1" }] };
    if (sql.includes("u.active_team")) {
      return {
        rows: [{ active_team: "team-1", actor_team_member_id: "admin-member", role_name: "Admin", is_admin: true }],
      };
    }
    if (sql.includes("JOIN teams t")) return { rows: memberInOrganization ? [{}] : [] };
    if (sql.includes("SELECT id, team_member_id FROM member_time_off")) {
      return { rows: [{ id: "entry-1", team_member_id: "target-member" }] };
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

  it("limits a team lead's list to themselves and their reports", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM organizations")) return { rows: [{ id: "org-1" }] };
      if (sql.includes("u.active_team")) {
        return {
          rows: [{ active_team: "team-1", actor_team_member_id: "lead-member", role_name: "Team Lead", is_admin: true }],
        };
      }
      if (sql.includes("team_lead_managed_members")) return { rows: [{ managed_member_id: "report-member" }] };
      return { rows: [] };
    });

    await TimeOffController.getTimeOff({ query: { activeTeamOnly: "true" }, user: admin } as any, response() as any);

    const [sql, params] = query.mock.calls[query.mock.calls.length - 1];
    expect(sql).toContain("mto.team_member_id = ANY($2::UUID[])");
    expect(params).toEqual(["org-1", ["lead-member", "report-member"], "team-1"]);
  });

  it("limits the list to the active team when asked", async () => {
    mockDb({ memberInOrganization: true });

    await TimeOffController.getTimeOff({ query: { activeTeamOnly: "true" }, user: admin } as any, response() as any);

    const [sql, params] = query.mock.calls[query.mock.calls.length - 1];
    expect(sql).toContain("tm.team_id = $2");
    expect(params).toEqual(["org-1", "team-1"]);
  });
});
