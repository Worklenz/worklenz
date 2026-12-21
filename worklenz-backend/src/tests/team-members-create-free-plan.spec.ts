jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

jest.mock("../shared/paddle-utils", () => ({
  __esModule: true,
  checkTeamSubscriptionStatus: jest.fn(),
  getFreePlanSettings: jest.fn(),
}));

jest.mock("../shared/team-seat-lock", () => ({
  __esModule: true,
  withTeamSeatLock: jest.fn(),
}));

jest.mock("../shared/deployment-mode", () => ({
  __esModule: true,
  isSelfHostedDeployment: jest.fn(() => false),
}));

jest.mock("../services/notifications/notifications.service", () => ({
  __esModule: true,
  NotificationsService: { sendTeamMembersInvitations: jest.fn() },
}));

jest.mock("../services/team-member-audit.service", () => ({
  __esModule: true,
  captureTeamMember: jest.fn(),
  logTeamEvent: jest.fn(),
  logTeamMemberChanges: jest.fn(),
  logTeamMemberEvent: jest.fn(),
}));

jest.mock("../services/audit-log.service", () => ({
  __esModule: true,
  actorFromSessionUser: jest.fn().mockReturnValue({}),
  logAuditEvent: jest.fn(),
  resolveOrganizationIdForUserId: jest.fn(),
}));

import db from "../config/db";
import TeamMembersController from "../controllers/team-members-controller";
import { checkTeamSubscriptionStatus, getFreePlanSettings } from "../shared/paddle-utils";
import { withTeamSeatLock } from "../shared/team-seat-lock";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const mockQuery = db.query as jest.Mock;
const mockCheckTeamSubscriptionStatus = checkTeamSubscriptionStatus as jest.Mock;
const mockGetFreePlanSettings = getFreePlanSettings as jest.Mock;
const mockWithTeamSeatLock = withTeamSeatLock as jest.Mock;

const freeSubscription = (count: number) => ({
  subscription_type: "FREE",
  subscription_status: "free",
  current_count: String(count),
  team_member_limit_override: false,
});

const makeRequest = () => createMockRequest({
  user: {
    id: "owner-user",
    owner_id: "owner-user",
    owner: true,
    team_id: "team-1",
    team_name: "Team",
  },
  body: { emails: ["guest-only@example.com"] },
});

const ownerUser = {
  id: "owner-user",
  owner_id: "owner-user",
  owner: true,
  team_id: "team-1",
  team_name: "Team",
};

type TargetTeamMembership = { active: boolean } | null;

const mockControllerDb = ({
  targetTeamUserMembership = null,
  targetTeamEmailMembership = null,
}: {
  targetTeamUserMembership?: TargetTeamMembership;
  targetTeamEmailMembership?: TargetTeamMembership;
} = {}) => {
  mockQuery.mockImplementation(async (sql: string) => {
    const text = String(sql);
    if (text.includes("SELECT active FROM team_members") && text.includes("WHERE user_id = $1 AND team_id = $2")) {
      return {
        rows: targetTeamUserMembership ? [targetTeamUserMembership] : [],
        rowCount: targetTeamUserMembership ? 1 : 0,
      };
    }
    if (text.includes("SELECT active FROM team_member_info_view") && text.includes("WHERE LOWER(email) = LOWER($1::TEXT) AND team_id = $2")) {
      return {
        rows: targetTeamEmailMembership ? [targetTeamEmailMembership] : [],
        rowCount: targetTeamEmailMembership ? 1 : 0,
      };
    }
    if (text.includes("JOIN roles r ON tm.role_id = r.id")) {
      return { rows: [{ name: "Member" }], rowCount: 1 };
    }
    if (text.includes("SELECT active FROM team_members")) {
      return { rows: [{ active: false }], rowCount: 1 };
    }
    if (text.includes("SELECT tmiv.email, t.user_id AS owner_id")) {
      return {
        rows: [{ email: "member@example.com", owner_id: "owner-user", is_guest_only: false }],
        rowCount: 1,
      };
    }
    if (text.includes("validate_invitation_link")) {
      return {
        rows: [{
          is_valid: true,
          team_id: "team-1",
          job_title_id: null,
          role_name: "Member",
          is_admin: false,
          link_id: "link-1",
        }],
        rowCount: 1,
      };
    }
    if (text.includes("FROM teams t") && text.includes("JOIN users u ON t.user_id = u.id")) {
      return {
        rows: [{ id: "owner-user", name: "Owner", team_name: "Team", owner_id: "owner-user" }],
        rowCount: 1,
      };
    }
    if (text.includes("create_team_member")) {
      return { rows: [{ new_members: [{ email: "guest-only@example.com" }] }], rowCount: 1 };
    }
    return { rows: [{ exists: false }], rowCount: 0 };
  });
};

describe("TeamMembersController.create free-plan seat limit", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetFreePlanSettings.mockResolvedValue({ team_member_limit: "5" });
    mockWithTeamSeatLock.mockImplementation(async (_teamId, callback) => callback());
    mockQuery.mockImplementation(async (sql: string) => {
      const text = String(sql);
      if (text.includes("LOWER(email) = LOWER")) return { rows: [{ exists: false }] };
      if (text.includes("create_team_member")) return { rows: [{ new_members: [{ email: "guest-only@example.com" }] }] };
      return { rows: [{ exists: false }] };
    });
  });

  it("counts a guest-only email as a new seat and rejects the invitation at the limit", async () => {
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.create(makeRequest(), res);

    expect(mockWithTeamSeatLock).toHaveBeenCalledWith("team-1", expect.any(Function));
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual(expect.objectContaining({
      error_code: "SEAT_LIMIT_EXCEEDED",
      current_members: 5,
      plan_seat_limit: 5,
      business_plan_limit: 25,
    }));
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(false);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("project_access_levels") && String(sql).includes("GUEST"))).toBe(true);
  });

  it("reads the member count while holding the outer team seat lock", async () => {
    const events: string[] = [];
    mockCheckTeamSubscriptionStatus.mockImplementation(async () => {
      events.push("read-count");
      return freeSubscription(5);
    });
    mockGetFreePlanSettings.mockImplementation(async () => {
      events.push("read-limit");
      return { team_member_limit: "5" };
    });
    mockWithTeamSeatLock.mockImplementation(async (_teamId, callback) => {
      events.push("lock-acquired");
      try {
        return await callback();
      } finally {
        events.push("lock-released");
      }
    });
    const res = createMockResponse();

    await TeamMembersController.create(makeRequest(), res);

    expect(mockCheckTeamSubscriptionStatus).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["lock-acquired", "read-count", "read-limit", "lock-released"]);
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual(expect.objectContaining({ current_members: 5 }));
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(false);
  });

  it("creates the invitation while holding the team seat lock", async () => {
    const events: string[] = [];
    mockCheckTeamSubscriptionStatus.mockImplementation(async () => {
      events.push("read-count");
      return freeSubscription(3);
    });
    mockGetFreePlanSettings.mockImplementation(async () => {
      events.push("read-limit");
      return { team_member_limit: "5" };
    });
    mockWithTeamSeatLock.mockImplementation(async (_teamId, callback) => {
      events.push("lock-acquired");
      try {
        return await callback();
      } finally {
        events.push("lock-released");
      }
    });
    mockQuery.mockImplementation(async (sql: string) => {
      const text = String(sql);
      if (text.includes("create_team_member")) {
        events.push("insert-invitation");
        return { rows: [{ new_members: [{ email: "guest-only@example.com" }] }] };
      }
      return { rows: [{ exists: false }] };
    });
    const res = createMockResponse();

    await TeamMembersController.create(makeRequest(), res);

    expect(res.body.done).toBe(true);
    expect(events).toEqual(["lock-acquired", "read-count", "read-limit", "insert-invitation", "lock-released"]);
  });

  it("still creates ordinary paid-plan invitations", async () => {
    mockCheckTeamSubscriptionStatus.mockResolvedValue({
      subscription_type: "PADDLE",
      subscription_status: "active",
      current_count: "1",
      team_member_limit_override: false,
      is_credit: false,
      is_custom: false,
      effective_user_limit: 5,
      quantity: 5,
    });
    const res = createMockResponse();

    await TeamMembersController.create(makeRequest(), res);

    expect(mockWithTeamSeatLock).toHaveBeenCalledWith("team-1", expect.any(Function));
    expect(res.body.done).toBe(true);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(true);
  });

  it("rejects a FREE-plan addTeamMember invitation at the member limit", async () => {
    mockControllerDb();
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.addTeamMember(
      createMockRequest({
        user: ownerUser,
        params: { id: "team-1" },
        body: { emails: ["guest-only@example.com"] },
      }),
      res,
    );

    expect(mockWithTeamSeatLock).toHaveBeenCalledWith("team-1", expect.any(Function));
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual(expect.objectContaining({
      error_code: "SEAT_LIMIT_EXCEEDED",
      current_members: 5,
      plan_seat_limit: 5,
      business_plan_limit: 25,
    }));
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(false);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("project_access_levels") && String(sql).includes("GUEST"))).toBe(true);
  });

  it("normalizes padded addTeamMember emails before counting and insertion", async () => {
    mockControllerDb();
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(3));
    const res = createMockResponse();

    await TeamMembersController.addTeamMember(
      createMockRequest({
        user: ownerUser,
        params: { id: "team-1" },
        body: { emails: [" Guest-Only@Example.com "] },
      }),
      res,
    );

    expect(res.body.done).toBe(true);
    const targetTeamLookup = mockQuery.mock.calls.find(([sql]) =>
      String(sql).includes("SELECT 1 FROM team_member_info_view") && String(sql).includes("LOWER(email) = $2"),
    );
    expect(targetTeamLookup?.[1]).toEqual(["team-1", "guest-only@example.com"]);
    const createCall = mockQuery.mock.calls.find(([sql]) => String(sql).includes("create_team_member"));
    expect(JSON.parse(createCall?.[1][0]).emails).toEqual(["guest-only@example.com"]);
  });

  it("normalizes a padded invitation-link email before counting and insertion", async () => {
    mockControllerDb();
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(3));
    const res = createMockResponse();

    const req = createMockRequest({
      user: { id: "invitee-user" },
      params: { token: "token-1" },
      body: { name: "Guest User", email: " Guest-Only@Example.com " },
    });
    req.get = jest.fn().mockReturnValue("test-agent");

    await TeamMembersController.acceptTeamInvitationByLink(req, res);

    expect(res.body.done).toBe(true);
    const countedSeatLookup = mockQuery.mock.calls.find(([sql]) =>
      String(sql).includes("FROM team_member_info_view tmiv") && String(sql).includes("LOWER(TRIM($2::TEXT))"),
    );
    expect(countedSeatLookup?.[1][1]).toBe("guest-only@example.com");
    const createCall = mockQuery.mock.calls.find(([sql]) => String(sql).includes("create_team_member"));
    expect(JSON.parse(createCall?.[1][0]).emails).toEqual(["guest-only@example.com"]);
  });

  it("does not apply the FREE new-seat limit to an active existing target-team member", async () => {
    mockControllerDb({ targetTeamEmailMembership: { active: true } });
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.acceptTeamInvitationByLink(
      createMockRequest({
        user: { id: "invitee-user" },
        params: { token: "token-1" },
        body: { name: "Guest User", email: " Guest-Only@Example.com " },
      }),
      res,
    );

    expect(res.body.done).toBe(true);
    expect(res.body.message).toBe("You are already a member of this team.");
    const membershipLookup = mockQuery.mock.calls.find(([sql]) =>
      String(sql).includes("WHERE LOWER(email) = LOWER($1::TEXT) AND team_id = $2"),
    );
    expect(membershipLookup?.[1]).toEqual(["guest-only@example.com", "team-1"]);
    expect(mockGetFreePlanSettings).not.toHaveBeenCalled();
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("set_active_team"))).toBe(true);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(false);
  });

  it("rejects an inactive target-team membership found by user id without switching teams", async () => {
    mockControllerDb({ targetTeamUserMembership: { active: false } });
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.acceptTeamInvitationByLink(
      createMockRequest({
        user: { id: "invitee-user" },
        params: { token: "token-1" },
        body: { name: "Guest User", email: "guest-only@example.com" },
      }),
      res,
    );

    expect(res.body.done).toBe(false);
    expect(res.body.message).toContain("inactive");
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("set_active_team"))).toBe(false);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(false);
    expect(mockGetFreePlanSettings).not.toHaveBeenCalled();
  });

  it("rejects an inactive target-team membership found by email without switching teams", async () => {
    mockControllerDb({ targetTeamEmailMembership: { active: false } });
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.acceptTeamInvitationByLink(
      createMockRequest({
        user: { id: "invitee-user" },
        params: { token: "token-1" },
        body: { name: "Guest User", email: "guest-only@example.com" },
      }),
      res,
    );

    expect(res.body.done).toBe(false);
    expect(res.body.message).toContain("inactive");
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("set_active_team"))).toBe(false);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(false);
    expect(mockGetFreePlanSettings).not.toHaveBeenCalled();
  });

  it("rejects a FREE-plan invitation-link join at the member limit", async () => {
    mockControllerDb();
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.acceptTeamInvitationByLink(
      createMockRequest({
        user: { id: "invitee-user" },
        params: { token: "token-1" },
        body: { name: "Guest User", email: "guest-only@example.com" },
      }),
      res,
    );

    expect(mockWithTeamSeatLock).toHaveBeenCalledWith("team-1", expect.any(Function));
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual(expect.objectContaining({
      error_code: "SEAT_LIMIT_EXCEEDED",
      current_members: 5,
      plan_seat_limit: 5,
      business_plan_limit: 25,
    }));
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("create_team_member"))).toBe(false);
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("project_access_levels") && String(sql).includes("GUEST"))).toBe(true);
  });

  it("rejects explicit FREE-plan reactivation at the member limit", async () => {
    mockControllerDb();
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.toggleMemberActiveStatus(
      createMockRequest({
        user: ownerUser,
        params: { id: "member-1" },
        query: { active: "true" },
      }),
      res,
    );

    expect(mockWithTeamSeatLock).toHaveBeenCalledWith("team-1", expect.any(Function));
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual(expect.objectContaining({
      error_code: "SEAT_LIMIT_EXCEEDED",
      current_members: 5,
      plan_seat_limit: 5,
      business_plan_limit: 25,
    }));
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("UPDATE team_members SET active"))).toBe(false);
  });

  it("rejects default-toggle FREE-plan reactivation at the member limit", async () => {
    mockControllerDb();
    mockCheckTeamSubscriptionStatus.mockResolvedValue(freeSubscription(5));
    const res = createMockResponse();

    await TeamMembersController.toggleMemberActiveStatus(
      createMockRequest({
        user: ownerUser,
        params: { id: "member-1" },
        query: {},
      }),
      res,
    );

    expect(mockWithTeamSeatLock).toHaveBeenCalledWith("team-1", expect.any(Function));
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual(expect.objectContaining({
      error_code: "SEAT_LIMIT_EXCEEDED",
      current_members: 5,
      plan_seat_limit: 5,
      business_plan_limit: 25,
    }));
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("UPDATE team_members SET active"))).toBe(false);
  });

});
