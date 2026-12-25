/**
 * Invites made while a per-user DirectPay checkout is charging the card must fit the seats being
 * bought, so activation can never store a seat limit below the active member count. Covers the
 * owner switching from a flat custom plan (no seat limit enforced) to a per-user plan.
 *
 * The owner seat lock is a real in-process mutex and seat state lives in memory: each invite runs
 * while the DirectPay call is in flight, exactly when the race used to happen.
 */
// These cases cover cloud plan limits; self-hosted deployments have none.
process.env.WORKLENZ_DEPLOYMENT_MODE = 'cloud';

const mockState = {
  count: 0,
  hold: null as number | null,
  perUserSeats: null as number | null,
  activatedLimit: null as number | null,
  lockEvents: [] as string[],
};

jest.mock("../shared/team-seat-lock", () => {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    withTeamSeatLock: (_teamId: string, fn: () => Promise<unknown>) => {
      const run = tail.then(async () => {
        mockState.lockEvents.push("acquire");
        try {
          return await fn();
        } finally {
          mockState.lockEvents.push("release");
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
});

jest.mock("../shared/paddle-utils", () => ({
  checkTeamSubscriptionStatus: jest.fn(async () => ({
    subscription_status: "active",
    subscription_type: "CUSTOM",
    is_custom: true,
    is_credit: false,
    team_member_limit_override: false,
    effective_user_limit: 25,
    current_count: String(mockState.count),
    custom_per_user_seats: mockState.perUserSeats,
    pending_checkout_seats: mockState.hold,
  })),
  getActiveTeamMemberCount: jest.fn(async () => ({ user_count: mockState.count, free_count: 0 })),
  getActiveGuestCount: jest.fn(async () => 0),
}));

jest.mock("../shared/seat-checkout-hold", () => ({
  createSeatCheckoutHold: jest.fn(async (_ownerId: string, seats: number) => {
    mockState.hold = seats;
    return "hold-1";
  }),
  releaseSeatCheckoutHold: jest.fn(async () => {
    mockState.hold = null;
  }),
}));

jest.mock("../shared/seat-identity", () => ({
  hasCountedSeat: jest.fn(async () => false),
  getReactivationSeatIncrement: jest.fn(async () => 1),
}));

jest.mock("../shared/guest-seat-limits", () => ({ getGuestSeatLimit: jest.fn() }));
jest.mock("../shared/paddle-requests", () => ({ updateUsers: jest.fn() }));
jest.mock("../shared/email", () => ({ sendEmail: jest.fn() }));
jest.mock("../shared/entitlements/entitlements-events", () => ({ emitOrgEntitlementsUpdated: jest.fn() }));
jest.mock("axios", () => ({ __esModule: true, default: { post: jest.fn() } }));

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM licensing_custom_plan_pricing")) {
        return {
          rows: [{
            id: "tier-business", included_users: 5, max_users: null,
            monthly_base_price: 0, monthly_per_user_price: 1000, annual_per_user_price: 10000,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO licensing_custom_subs")) {
        mockState.activatedLimit = Number(params[2]);
        mockState.perUserSeats = Number(params[2]);
        return { rows: [{ id: "sub-1" }], rowCount: 1 };
      }
      if (sql.includes("UPDATE organizations")) return { rows: [{ license_type_id: "lt-1" }], rowCount: 1 };
      // An active guest-only member being given regular project access.
      if (sql.includes("SELECT tm.active, tmiv.email")) {
        return { rows: [{ active: true, email: "guest@example.com", owner_id: "owner-1" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }),
  },
}));

import axios from "axios";
import db from "../config/db";
import { emitOrgEntitlementsUpdated } from "../shared/entitlements/entitlements-events";
import BillingController from "../controllers/billing-controller";
import TeamMembersController from "../controllers/team-members-controller";
import ProjectMembersController from "../controllers/project-members-controller";
import * as projectAccess from "../shared/project-access";
import * as emailTemplates from "../shared/email-templates";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const OWNER = { id: "owner-1", owner_id: "owner-1", team_id: "team-1" };
const SEATS_BOUGHT = 3;

type Invite = (res: ReturnType<typeof createMockResponse>) => Promise<unknown>;

const invites: Record<string, Invite> = {
  "TeamMembersController.addTeamMember": res =>
    TeamMembersController.addTeamMember(
      createMockRequest({ params: { id: "team-1" }, body: { emails: ["new@example.com"] }, user: OWNER }),
      res,
    ),
  "ProjectMembersController.createByEmail": res =>
    ProjectMembersController.createByEmail(
      createMockRequest({
        body: { project_id: "project-1", email: "new@example.com", access_level: "MEMBER" },
        user: OWNER,
      }),
      res,
    ),
  "ProjectMembersController.create (guest-only member given regular access)": res =>
    ProjectMembersController.create(
      createMockRequest({
        body: { project_id: "project-1", team_member_id: "tm-guest", access_level: "MEMBER" },
        user: OWNER,
      }),
      res,
    ),
};

/** Pay with a saved card, running `invite` while DirectPay is charging it. */
async function checkoutWithConcurrentInvite(invite: Invite) {
  const inviteRes = createMockResponse();
  jest.mocked(axios.post).mockImplementation(async () => {
    // The checkout's lock is released before this call, so the invite is not blocked by it.
    await invite(inviteRes);
    const payload = { status: 200, data: { transaction: { status: "SUCCESS", id: "txn-1", channel: "card" } } };
    return { data: Buffer.from(JSON.stringify(payload)).toString("base64") };
  });

  const payRes = createMockResponse();
  await BillingController.payWithCard(
    createMockRequest({
      body: {
        wallet_id: "w-1", card_id: "1", order_id: "order-1",
        plan: "startup", seats: SEATS_BOUGHT, billing_type: "month", currency: "LKR",
      },
      user: OWNER,
    }),
    payRes,
  );
  return { inviteRes, payRes };
}

describe("DirectPay checkout seat hold with concurrent invites", () => {
  beforeAll(() => {
    process.env.DP_MERCHANT_ID = "merchant";
    process.env.DP_SECRET_KEY = "secret";
  });

  beforeEach(() => {
    Object.assign(mockState, { count: SEATS_BOUGHT, hold: null, perUserSeats: null, activatedLimit: null, lockEvents: [] });
    jest.spyOn(BillingController as any, "decodeDirectPayApiResponse").mockImplementation((data: any) =>
      JSON.parse(Buffer.from(String(data), "base64").toString()));
    jest.spyOn(projectAccess, "getProjectAccessForRequest").mockResolvedValue(projectAccess.buildProjectAccess({
      teamRole: "Owner", isGuest: false, isActive: true, accessLevel: null,
      financeAccess: true, canCreateProjectsFromTemplates: true, isProjectMember: true,
    }));
    jest.spyOn(emailTemplates, "sendInvitationEmail").mockResolvedValue(undefined);
    jest.spyOn(ProjectMembersController, "checkIfUserAlreadyExistsInTeam").mockResolvedValue(false);
    jest.spyOn(TeamMembersController, "createOrInviteMembers").mockImplementation(async (body: any) => {
      mockState.count += (body.emails?.length || 1);
      return [{ team_member_id: "tm-new" }] as any;
    });
    jest.spyOn(ProjectMembersController, "createOrInviteMembers").mockImplementation(async (body: any) => {
      // Regular access turns the guest-only member into a counted seat.
      if (body.team_member_id === "tm-guest") mockState.count += 1;
      return { member: { id: "pm-1" } } as any;
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(Object.keys(invites))(
    "%s cannot take a seat beyond the purchase while the card is charged",
    async name => {
      // The team is full at exactly the seats being bought, on a flat custom plan with no enforced limit.
      const { inviteRes, payRes } = await checkoutWithConcurrentInvite(invites[name]);

      expect(payRes.send).toHaveBeenCalledWith(expect.objectContaining({ done: true }));
      expect(inviteRes.send).toHaveBeenCalledWith(
        expect.objectContaining({
          done: false,
          body: expect.objectContaining({ error_code: "SEAT_LIMIT_EXCEEDED" }),
        }),
      );
      expect(mockState.activatedLimit).toBe(SEATS_BOUGHT);
      expect(mockState.count).toBeLessThanOrEqual(mockState.activatedLimit as number);
      expect(mockState.hold).toBeNull();
    },
  );

  it.each(Object.keys(invites))("%s still fits a seat that the purchase covers", async name => {
    mockState.count = SEATS_BOUGHT - 1;
    const { inviteRes } = await checkoutWithConcurrentInvite(invites[name]);

    expect(inviteRes.send).toHaveBeenCalledWith(expect.objectContaining({ done: true }));
    expect(mockState.count).toBe(SEATS_BOUGHT);
    expect(mockState.activatedLimit).toBe(SEATS_BOUGHT);
  });

  it("checks the seats and takes the hold under the owner's seat lock, and releases it after", async () => {
    await checkoutWithConcurrentInvite(async () => undefined);
    // One lock for the checkout's recheck + hold; it is released before DirectPay is called.
    expect(mockState.lockEvents).toEqual(["acquire", "release"]);
    expect(mockState.hold).toBeNull();
  });

  it("tells open tabs to reload billing info after a successful activation", async () => {
    jest.mocked(emitOrgEntitlementsUpdated).mockClear();
    await checkoutWithConcurrentInvite(async () => undefined);
    expect(emitOrgEntitlementsUpdated).toHaveBeenCalledWith("owner-1", "seat_checkout_hold_released");
  });

  it("cancels a past-due or suspended subscription that the activated one replaces", async () => {
    await checkoutWithConcurrentInvite(async () => undefined);
    const retire = jest.mocked(db.query).mock.calls.find(([sql]) =>
      String(sql).includes("SET status = 'cancelled'"));
    expect(retire).toBeDefined();
    expect(String(retire![0])).toContain("status IN ('past_due', 'suspended')");
    expect(retire![1]).toEqual(["owner-1", "sub-1"]);
  });

  it("without a checkout, a flat custom plan keeps its unenforced limit", async () => {
    const res = createMockResponse();
    await invites["TeamMembersController.addTeamMember"](res);
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ done: true }));
  });
});
