jest.mock("../config/db", () => {
  const query = jest.fn();
  const release = jest.fn();
  // The approval runs on one dedicated client; its statements share the query mock.
  const connect = jest.fn(async () => ({
    query: (sql: string, params?: unknown[]) => (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) ? Promise.resolve({}) : query(sql, params)),
    release,
  }));
  return { __esModule: true, default: { query, pool: { connect } } };
});
jest.mock("../shared/email", () => ({ sendEmail: jest.fn() }));
jest.mock("../controllers/team-members-controller", () => ({ __esModule: true, default: { create: jest.fn() } }));

import db from "../config/db";
import OrganizationJoinController from "../controllers/organization-join-controller";
import TeamMembersController from "../controllers/team-members-controller";

const query = db.query as jest.Mock;
const create = TeamMembersController.create as unknown as jest.Mock;

const makeRes = () => {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => ((res.statusCode = code), res);
  res.send = (body: unknown) => ((res.body = body), res);
  return res;
};
const makeReq = () => ({ params: { id: "req-1" }, body: { team_id: "team-1" }, user: { id: "admin-1", owner_id: "owner-1", team_id: "team-1" } }) as any;

const pendingRequest = {
  id: "req-1",
  email: "col@acme.com",
  current_email: "Col@acme.com",
  user_id: "u-2",
  organization_id: "org-1",
  email_verified_at: new Date(),
};

beforeEach(() => {
  query.mockReset();
  create.mockReset();
});

describe("OrganizationJoinController.approve", () => {
  it("invites through the member flow and marks the request approved", async () => {
    query
      .mockResolvedValueOnce({ rows: [pendingRequest], rowCount: 1 }) // load request
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 }) // domain still verified
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // not a member yet
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // update status
    create.mockImplementation(async (req: any, res: any) => {
      expect(req.body).toEqual({ emails: ["col@acme.com"], role_name: "Member" });
      return res.status(200).send({ done: true, body: [], message: null });
    });

    const res = makeRes();
    await OrganizationJoinController.approve(makeReq(), res);

    expect(res.body.done).toBe(true);
    const update = query.mock.calls[3];
    expect(query.mock.calls[0][0]).toContain("FOR UPDATE OF jr");
    expect(query.mock.calls[0][0]).toContain("u.is_deleted IS NOT TRUE");
    expect(update[0]).toContain("SET status = 'APPROVED'");
    expect(update[1]).toEqual(["req-1", "admin-1", "team-1"]);
  });

  it("leaves the request pending and relays the reason when the invite is refused (e.g. seat limit)", async () => {
    query
      .mockResolvedValueOnce({ rows: [pendingRequest], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    create.mockImplementation(async (_req: any, res: any) =>
      res.status(200).send({ done: false, body: null, message: "Trial users cannot exceed 10 team members." }),
    );

    const res = makeRes();
    await OrganizationJoinController.approve(makeReq(), res);

    expect(res.body.done).toBe(false);
    expect(res.body.message).toBe("Trial users cannot exceed 10 team members.");
    expect(res.body.body).toEqual({ code: "INVITE_REFUSED" });
    expect(query).toHaveBeenCalledTimes(3); // no status update
  });

  it("passes on the seat limit code, which the invite flow sends without a message", async () => {
    query
      .mockResolvedValueOnce({ rows: [pendingRequest], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    create.mockImplementation(async (_req: any, res: any) =>
      res.status(200).send({ done: false, body: { error_code: "SEAT_LIMIT_EXCEEDED" }, message: null }),
    );

    const res = makeRes();
    await OrganizationJoinController.approve(makeReq(), res);

    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual({ code: "SEAT_LIMIT_EXCEEDED" });
    expect(res.body.message).toContain("no free seats");
    expect(query).toHaveBeenCalledTimes(3); // no status update
  });

  it("refuses when the domain is no longer verified or the email is no longer verified", async () => {
    query
      .mockResolvedValueOnce({ rows: [pendingRequest], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = makeRes();
    await OrganizationJoinController.approve(makeReq(), res);

    expect(res.body.done).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([{ team_id: "team-2" }, {}])("does nothing when the admin confirmed another team: %p", async body => {
    const res = makeRes();
    await OrganizationJoinController.approve({ ...makeReq(), body }, res);

    expect(res.body).toMatchObject({ done: false, body: { code: "TEAM_CHANGED" } });
    expect(query).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("returns 404 for a request outside the admin's organization", async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const res = makeRes();
    await OrganizationJoinController.approve(makeReq(), res);
    expect(res.statusCode).toBe(404);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses when the account's address changed after the request", async () => {
    query
      .mockResolvedValueOnce({ rows: [{ ...pendingRequest, current_email: "col@other.com" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 });

    const res = makeRes();
    await OrganizationJoinController.approve(makeReq(), res);

    expect(res.body.body).toEqual({ code: "NO_LONGER_VALID" });
    expect(create).not.toHaveBeenCalled();
  });

  it("only closes the request when the person is already in the team", async () => {
    query
      .mockResolvedValueOnce({ rows: [pendingRequest], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 }) // already a member
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = makeRes();
    await OrganizationJoinController.approve(makeReq(), res);

    expect(res.body.done).toBe(true);
    expect(create).not.toHaveBeenCalled();
    expect(query.mock.calls[3][0]).toContain("SET status = 'APPROVED'");
  });
});
