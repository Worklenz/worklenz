import db from "../config/db";
import { getMemberOverage, reevaluateDowngradeAfterInvitationAccepted, reevaluateDowngradeAfterInvitedSignup } from "../services/plan-downgrade-service";

jest.mock("../config/db", () => ({
  query: jest.fn(),
  connect: jest.fn(),
}));

const mockDbQuery = db.query as jest.Mock;

describe("member overage seat count", () => {
  const originalDeploymentMode = process.env.WORKLENZ_DEPLOYMENT_MODE;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
  });

  afterAll(() => {
    if (originalDeploymentMode === undefined) {
      delete process.env.WORKLENZ_DEPLOYMENT_MODE;
    } else {
      process.env.WORKLENZ_DEPLOYMENT_MODE = originalDeploymentMode;
    }
  });

  it("excludes pending invitations and members without an account from the seat count query", async () => {
    mockDbQuery
      .mockResolvedValueOnce({
        rows: [
          {
            subscription_status: "life_time_deal",
            subscription_type: "LIFE_TIME_DEAL",
            business_plan_override: false,
            team_member_limit_override: false,
            downgrade_grace_ends_at: null,
            downgrade_reason: null,
            downgrade_retained_emails: null,
            active_plan_trial: null,
            plan_trial_end_date: null,
            plan_name: null,
            billing_provider: null,
            quantity: null,
            redeemed_codes_count: 1,
            is_ltd: true,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          { email: "owner@example.com", is_owner: true, is_admin: false, is_read_only: false },
          { email: "admin@example.com", is_owner: false, is_admin: true, is_read_only: false },
        ],
      });

    const result = await getMemberOverage("owner-1");

    const membersSql: string = mockDbQuery.mock.calls[1][0];
    expect(membersSql).toContain("tm.user_id IS NOT NULL");
    expect(membersSql).toMatch(/NOT EXISTS\s*\(\s*SELECT 1\s*FROM email_invitations ei_pending\s*WHERE ei_pending\.team_member_id = tm\.id\s*\)/);
    expect(result.activeCount).toBe(2);
    expect(result.isOverLimit).toBe(false);
  });

  describe("reevaluateDowngradeAfterInvitationAccepted", () => {
    it("does nothing without a team id", async () => {
      await reevaluateDowngradeAfterInvitationAccepted(undefined);
      expect(mockDbQuery).not.toHaveBeenCalled();
    });

    it("stops when the team has no owner", async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      await reevaluateDowngradeAfterInvitationAccepted("team-1");
      expect(mockDbQuery).toHaveBeenCalledTimes(1);
      expect(mockDbQuery.mock.calls[0][1]).toEqual(["team-1"]);
    });

    it("never throws when the lookup fails", async () => {
      mockDbQuery.mockRejectedValueOnce(new Error("db down"));
      await expect(reevaluateDowngradeAfterInvitationAccepted("team-1")).resolves.toBeUndefined();
    });

    it("runs the evaluation in a transaction with lock and statement timeouts, and rolls back on failure", async () => {
      const clientQuery = jest.fn().mockImplementation((sql: string) => {
        if (sql.includes("FROM organizations")) return Promise.reject(new Error("canceling statement due to lock timeout"));
        return Promise.resolve({ rows: [] });
      });
      const release = jest.fn();
      (db.connect as jest.Mock).mockResolvedValueOnce({ query: clientQuery, release });
      mockDbQuery.mockResolvedValueOnce({ rows: [{ user_id: "owner-1" }] });

      await expect(reevaluateDowngradeAfterInvitationAccepted("team-1")).resolves.toBeUndefined();

      const sqls = clientQuery.mock.calls.map(c => String(c[0]));
      expect(sqls[0]).toBe("BEGIN");
      expect(sqls[1]).toContain("set_config('lock_timeout'");
      expect(sqls[1]).toContain("set_config('statement_timeout'");
      expect(sqls).toContain("ROLLBACK");
      expect(sqls).not.toContain("COMMIT");
      expect(release).toHaveBeenCalledTimes(1);
    });

    it("ignores a signup whose user did not join the requested team", async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      await reevaluateDowngradeAfterInvitationAccepted("team-1", "user-1");
      expect(mockDbQuery).toHaveBeenCalledTimes(1);
      expect(mockDbQuery.mock.calls[0][1]).toEqual(["team-1", "user-1"]);
      expect(db.connect).not.toHaveBeenCalled();
    });

    it("keeps the pending request when the evaluation fails", async () => {
      const clientQuery = jest.fn().mockImplementation((sql: string) =>
        sql.includes("FROM organizations") ? Promise.reject(new Error("lock timeout")) : Promise.resolve({ rows: [] }));
      (db.connect as jest.Mock).mockResolvedValueOnce({ query: clientQuery, release: jest.fn() });
      mockDbQuery
        .mockResolvedValueOnce({ rows: [{ user_id: "owner-1" }] })
        .mockResolvedValueOnce({ rows: [{ requested_at: "2026-12-24 10:00:00+00" }] });

      await reevaluateDowngradeAfterInvitationAccepted("team-1");

      expect(mockDbQuery.mock.calls.some(c => String(c[0]).startsWith("DELETE"))).toBe(false);
    });
  });

  describe("reevaluateDowngradeAfterInvitedSignup", () => {
    it("re-evaluates every team the new user joined", async () => {
      mockDbQuery
        .mockResolvedValueOnce({ rows: [{ team_id: "team-1" }, { team_id: "team-2" }] })
        .mockResolvedValue({ rows: [] });
      await reevaluateDowngradeAfterInvitedSignup("user-1");
      expect(mockDbQuery.mock.calls.map(c => c[1])).toEqual([["user-1"], ["team-1", "user-1"], ["team-2", "user-1"]]);
    });

    it("never throws when the lookup fails", async () => {
      mockDbQuery.mockRejectedValueOnce(new Error("db down"));
      await expect(reevaluateDowngradeAfterInvitedSignup("user-1")).resolves.toBeUndefined();
    });
  });
});
