jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/email", () => ({ sendEmail: jest.fn() }));
jest.mock("../services/notifications/notifications.service", () => ({ NotificationsService: { createNotification: jest.fn() } }));
jest.mock("../controllers/team-members-controller", () => ({ __esModule: true, default: { create: jest.fn() } }));
jest.mock("../services/plan-downgrade-service", () => ({ reevaluateDowngradeAfterInvitationAccepted: jest.fn() }));

import db from "../config/db";
import OrganizationJoinController from "../controllers/organization-join-controller";
import { reevaluateDowngradeAfterInvitationAccepted } from "../services/plan-downgrade-service";

const query = db.query as jest.Mock;
const MEMBER = "11111111-1111-4111-8111-111111111111";
const makeRes = () => {
  const res: any = { body: undefined };
  res.status = () => res;
  res.send = (body: unknown) => ((res.body = body), res);
  return res;
};
const run = async (action: "discover" | "acceptInvitation", body: unknown = {}) => {
  const res = makeRes();
  await OrganizationJoinController[action]({ body, user: { id: "u-1" } } as any, res);
  return res.body;
};

const previous = process.env.INVITE_FIRST_SIGNUP;
beforeEach(() => {
  query.mockReset();
  jest.mocked(reevaluateDowngradeAfterInvitationAccepted).mockReset();
  process.env.INVITE_FIRST_SIGNUP = "true";
});
afterAll(() => {
  if (previous === undefined) delete process.env.INVITE_FIRST_SIGNUP;
  else process.env.INVITE_FIRST_SIGNUP = previous;
});

describe("OrganizationJoinController invitations", () => {
  const answer = (sql: string) => {
    if (sql.includes("pending_signup_invitations"))
      return { rows: [{ team_member_id: MEMBER, team_id: "t-1", organization_id: "org-1", team_name: "Design", team_owner: "Ann" }] };
    if (sql.includes("discover_organizations_for_user"))
      return { rows: [{ organizations: [{ organization_id: "org-1" }, { organization_id: "org-2" }] }] };
    if (sql.includes("email_verified")) return { rows: [{ email_verified: true }] };
    return { rows: [] };
  };

  it("lists the invitations, and does not also offer to ask that organization", async () => {
    query.mockImplementation(async (sql: string) => answer(sql));
    const { body } = await run("discover");
    expect(body.invitations).toEqual([{ team_member_id: MEMBER, team_name: "Design", team_owner: "Ann" }]);
    expect(body.organizations.map((o: { organization_id: string }) => o.organization_id)).toEqual(["org-2"]);
  });

  it("changes nothing while invite-first signup is off", async () => {
    process.env.INVITE_FIRST_SIGNUP = "false";
    query.mockImplementation(async (sql: string) => answer(sql));
    const { body } = await run("discover");
    expect(body.invitations).toEqual([]);
    expect(body.organizations).toHaveLength(2);
    expect((await run("acceptInvitation", { team_member_id: MEMBER })).done).toBe(false);
  });

  it("joins the team as the signed-in user and re-checks its seats", async () => {
    query.mockResolvedValueOnce({ rows: [{ team_id: "t-1" }] });
    expect(await run("acceptInvitation", { team_member_id: MEMBER, user_id: "u-9" })).toMatchObject({ done: true, body: { team_id: "t-1" } });
    expect(query.mock.calls[0][1]).toEqual(["u-1", MEMBER]);
    expect(reevaluateDowngradeAfterInvitationAccepted).toHaveBeenCalledWith("t-1");
  });

  it("refuses an invitation the database does not offer", async () => {
    query.mockResolvedValueOnce({ rows: [{ team_id: null }] });
    expect(await run("acceptInvitation", { team_member_id: MEMBER })).toMatchObject({ done: false, body: { code: "NOT_AVAILABLE" } });
    expect(reevaluateDowngradeAfterInvitationAccepted).not.toHaveBeenCalled();
  });

  it.each([undefined, 5, "x", { a: 1 }])("refuses the malformed id %p without a query", async id => {
    expect((await run("acceptInvitation", { team_member_id: id })).done).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});
