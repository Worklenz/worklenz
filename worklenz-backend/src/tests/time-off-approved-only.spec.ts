/**
 * Only APPROVED time off may reduce capacity or raise conflicts. Pending, rejected and cancelled
 * rows must never reach these readers' results.
 */
jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));
// Run the capacity queries on a fake client instead of a real connection.
jest.mock("../shared/without-jit", () => ({
  withReadOnlyWithoutJit: async (cb: (client: { query: jest.Mock }) => unknown) => cb({ query: mockCapacityQuery }),
}));

import fs from "fs";
import path from "path";
import db from "../config/db";
import CapacityController from "../controllers/schedule-v2/capacity-controller";
import TaskTimelineController from "../controllers/schedule-v2/task-timeline-controller";
import { loadTimeOff } from "../controllers/reporting/reporting-capacity";

const mockCapacityQuery = jest.fn();
const query = db.query as jest.Mock;

function response() {
  const res = { status: jest.fn(), send: jest.fn() };
  res.status.mockReturnValue(res);
  res.send.mockReturnValue(res);
  return res;
}

describe("approved-only time off readers", () => {
  beforeEach(() => {
    query.mockReset();
    mockCapacityQuery.mockReset();
  });

  it("reporting loadTimeOff reads approved rows only", async () => {
    query.mockResolvedValue({ rows: [] });

    await loadTimeOff(["member-1"], "2026-12-01", "2026-12-31");

    expect(query.mock.calls[0][0]).toContain("status = 'approved'");
  });

  it("the task time-off conflict check reads approved rows only", async () => {
    query
      .mockResolvedValueOnce({
        rows: [{ id: "t1", start_date: "2026-12-21", end_date: "2026-12-23", assignee_ids: ["member-1"] }],
      })
      .mockResolvedValue({ rows: [] });

    await TaskTimelineController.getTaskConflicts({ params: { taskId: "t1" } } as any, response() as any);

    const timeOffSql = query.mock.calls.map(([sql]) => String(sql)).find(sql => sql.includes("FROM member_time_off"));
    expect(timeOffSql).toContain("mto.status = 'approved'");
    // One overlap test on whole dates: a leave touching only the first or last day still counts.
    expect(timeOffSql).toContain("mto.start_date::date <= $3::timestamptz::date");
    expect(timeOffSql).toContain("mto.end_date::date >= $2::timestamptz::date");
  });

  describe("the capacity function migration", () => {
    const migrationDir = path.join(__dirname, "../../database/pg-migrations");
    const read = (name: string) => fs.readFileSync(path.join(migrationDir, name), "utf8");
    const up = (file: string) => {
      const parts: string[] = [];
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      require(path.join(migrationDir, file)).up({ sql: (s: string) => parts.push(s) });
      return parts.join("\n");
    };

    it("replaces both capacity functions so only approved leave counts", () => {
      const sql = up("1796700001000_capacity_approved_only.js");

      expect(sql).toContain("CREATE OR REPLACE FUNCTION calculate_member_capacity_scoped(");
      expect(sql).toContain("CREATE OR REPLACE FUNCTION calculate_member_capacity(");
      expect(sql.match(/AND mto\.status = 'approved'/g)).toHaveLength(2);
      // The time-off join is the only thing that changed.
      expect(sql).not.toMatch(/DROP FUNCTION/i);
    });

    it("backfills every existing row as approved before status becomes NOT NULL", () => {
      const sql = up("1796700000000_time_off_approval.js");

      expect(sql.indexOf("SET status       = 'approved'")).toBeGreaterThan(-1);
      expect(sql.indexOf("SET status       = 'approved'")).toBeLessThan(sql.indexOf("ALTER COLUMN status SET NOT NULL"));
      expect(sql).toContain("CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled'))");
      // Rolling deploy: instances still on the old code insert without a status.
      expect(sql).toContain("ALTER COLUMN status SET DEFAULT 'approved'");
      expect(sql).toContain("(organization_id, status, start_date)");
    });

    it("does not ship the migration that drops the status default", () => {
      expect(fs.existsSync(path.join(migrationDir, "1796700002000_time_off_status_drop_default.js"))).toBe(false);
      expect(read("1796700000000_time_off_approval.js")).toContain("SET DEFAULT 'approved'");
    });
  });

  describe("leave type privacy on the Planner capacity feed", () => {
    const memberRow = (id: string) => ({ team_member_id: id, member_name: id, member_email: `${id}@x` });
    const capacityRow = { date: "2026-12-21", time_off_hours: "8", is_time_off: true, time_off_type: "sick", projects: [] };

    function mockFeed(roleName = "Member") {
      query.mockImplementation(async (sql: string) => {
        if (sql.includes("SELECT id FROM organizations")) return { rows: [{ id: "org-1" }] };
        if (sql.includes("AS actor_team_member_id")) {
          return { rows: [{ active_team: "team-1", actor_team_member_id: "me", role_name: roleName, is_admin: ["owner", "admin"].includes(roleName.toLowerCase()) }] };
        }
        if (sql.includes("JOIN organizations o ON o.user_id = t.user_id")) return { rows: [{ organization_id: "org-1", active_team: "team-1" }] };
        if (sql.includes("FROM team_members tm")) return { rows: [memberRow("ann"), memberRow("bob")] };
        return { rows: [] };
      });
      mockCapacityQuery.mockResolvedValue({ rows: [capacityRow] });
    }

    const run = async (user: Record<string, unknown>, roleName = "Member") => {
      mockFeed(roleName);
      const res = response();
      await CapacityController.getDailyCapacity(
        { query: { startDate: "2026-12-21", endDate: "2026-12-21" }, user } as any,
        res as any
      );
      const members = res.send.mock.calls[0][0].body as Array<{ team_member_id: string; daily_capacity: any[] }>;
      return Object.fromEntries(members.map(m => [m.team_member_id, m.daily_capacity[0].time_off_type]));
    };

    it("shows only 'time off' (no type) for other people to a regular member", async () => {
      const types = await run({ id: "bob-user", team_member_id: "bob", team_id: "team-1", owner: false, is_admin: false });

      expect(types).toEqual({ ann: null, bob: "sick" });
    });

    it("hides every type from a team lead's view of their reports", async () => {
      const types = await run({ id: "lead-user", team_member_id: "lead", team_id: "team-1", owner: false, is_admin: false }, "Team Lead");

      expect(types).toEqual({ ann: null, bob: null });
    });

    it("hides every type from a Team Lead whose session is_admin is TRUE (admin_role)", async () => {
      const types = await run({ id: "lead-user", team_member_id: "lead", team_id: "team-1", owner: false, is_admin: true }, "Team Lead");

      expect(types).toEqual({ ann: null, bob: null });
    });

    it("shows all types to an owner and to an admin", async () => {
      expect(await run({ id: "o", team_member_id: "o", team_id: "team-1", owner: true }, "Owner")).toEqual({ ann: "sick", bob: "sick" });
      expect(await run({ id: "a", team_member_id: "a", team_id: "team-1", owner: false, is_admin: true }, "Admin")).toEqual({ ann: "sick", bob: "sick" });
    });
  });
});
