import db from "../config/db";
import { getMemberOverage, reevaluateDowngradeAfterInvitationAccepted } from "../services/plan-downgrade-service";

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
  });
});
