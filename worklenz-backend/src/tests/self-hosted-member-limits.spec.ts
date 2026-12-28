jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

jest.mock("../shared/team-seat-lock", () => ({
  withTeamSeatLock: (_teamId: string, fn: () => unknown) => fn(),
}));

jest.mock("../shared/paddle-utils", () => ({
  ...jest.requireActual("../shared/paddle-utils"),
  checkTeamSubscriptionStatus: jest.fn(),
  getActiveGuestCount: jest.fn(),
}));

import db from "../config/db";
import TeamMembersController from "../controllers/team-members-controller";
import { checkTeamSubscriptionStatus, getActiveGuestCount } from "../shared/paddle-utils";
import { isSelfHostedLicense } from "../shared/deployment-mode";
import { getGuestSeatLimit } from "../shared/guest-seat-limits";

const mockedSubscription = checkTeamSubscriptionStatus as jest.Mock;
const mockedGuestCount = getActiveGuestCount as jest.Mock;

// The license row left behind on self-hosted installs that signed up while signups started trials.
const staleTrial = {
  subscription_type: "TRIAL",
  subscription_status: "trialing",
  current_count: "23",
};

const originalMode = process.env.WORKLENZ_DEPLOYMENT_MODE;

afterAll(() => {
  if (originalMode === undefined) delete process.env.WORKLENZ_DEPLOYMENT_MODE;
  else process.env.WORKLENZ_DEPLOYMENT_MODE = originalMode;
});

describe("isSelfHostedLicense", () => {
  it("is true on a self-hosted deployment whatever the license row says", () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";
    expect(isSelfHostedLicense(staleTrial)).toBe(true);
  });

  it("follows the license row on a cloud deployment", () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
    expect(isSelfHostedLicense(staleTrial)).toBe(false);
    expect(isSelfHostedLicense({ subscription_type: "SELF_HOSTED" })).toBe(true);
  });

  it("keeps a self-hosted license while a plan trial is active", async () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
    (db.query as jest.Mock).mockResolvedValueOnce({
      rows: [{ subscription_type: "SELF_HOSTED", active_plan_trial: "BUSINESS_LARGE" }],
    });
    const { checkTeamSubscriptionStatus: actualCheck } = jest.requireActual("../shared/paddle-utils");

    const subscription = await actualCheck("team-1");

    expect(subscription.subscription_type).toBe("BUSINESS_TRIAL");
    expect(isSelfHostedLicense(subscription)).toBe(true);
  });
});

describe("member limits with a stale trial license", () => {
  beforeEach(() => {
    mockedSubscription.mockResolvedValue(staleTrial);
    mockedGuestCount.mockResolvedValue(5);
  });

  const addMember = async () => {
    const invite = jest.spyOn(TeamMembersController, "createOrInviteMembers").mockResolvedValue([]);
    const req: any = {
      params: { id: "team-1" },
      body: { emails: ["new@example.com"] },
      user: { id: "user-1", team_id: "team-1" },
    };
    const res: any = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };

    await TeamMembersController.addTeamMember(req, res);

    return { invite, response: res.send.mock.calls[0][0] };
  };

  it("adds a member past the trial limit when self-hosted", async () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";

    const { invite, response } = await addMember();

    expect(response.done).toBe(true);
    expect(invite).toHaveBeenCalledTimes(1);
  });

  it("still enforces the trial limit on cloud", async () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

    const { invite, response } = await addMember();

    expect(response.done).toBe(false);
    expect(invite).not.toHaveBeenCalled();
  });

  it("allows unlimited guests when self-hosted", async () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";

    await expect(getGuestSeatLimit("team-1")).resolves.toMatchObject({
      guest_limit: -1,
      can_add_guest: true,
    });
  });

  it("still blocks trial guests on cloud", async () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

    await expect(getGuestSeatLimit("team-1")).resolves.toMatchObject({
      guest_limit: 0,
      can_add_guest: false,
    });
  });
});
