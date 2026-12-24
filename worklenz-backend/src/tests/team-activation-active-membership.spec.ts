import db from "../config/db";
import TeamsController from "../controllers/teams-controller";
import { reevaluateDowngradeAfterInvitationAccepted } from "../services/plan-downgrade-service";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({
  query: jest.fn(),
  connect: jest.fn(),
}));

jest.mock("../services/plan-downgrade-service", () => ({
  reevaluateDowngradeAfterInvitationAccepted: jest.fn(),
}));

const mockDbQuery = db.query as jest.Mock;
const mockReevaluate = reevaluateDowngradeAfterInvitationAccepted as jest.Mock;

describe("TeamsController.activate", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("only switches to a team where the caller has an active membership", async () => {
    mockDbQuery.mockResolvedValue({ rows: [] });
    const req = createMockRequest({ user: { id: "user-1" }, body: { id: "team-1" } });

    await TeamsController.activate(req, createMockResponse());

    const sql: string = mockDbQuery.mock.calls[0][0];
    // The predicate must sit in the UPDATE users gate, not in some other part of the query.
    expect(sql).toMatch(
      /UPDATE users SET active_team = \$1[\s\S]*?WHERE id = \$2 AND EXISTS \(\s*SELECT 1 FROM team_members WHERE team_id = \$1 AND user_id = \$2 AND active = TRUE\s*\)/
    );
  });

  it("fails with 403 and does not touch the session when no team was switched", async () => {
    mockDbQuery.mockResolvedValue({ rows: [] });
    const req = createMockRequest({ user: { id: "user-1" }, body: { id: "team-1" } });
    const res = createMockResponse();

    await TeamsController.activate(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.done).toBe(false);
    expect(mockDbQuery).toHaveBeenCalledTimes(1); // no session refresh
    expect(mockReevaluate).not.toHaveBeenCalled();
  });

  it("does not re-evaluate the plan when no invitation was consumed", async () => {
    mockDbQuery.mockResolvedValue({ rows: [{ id: "user-1", removed: 0 }] });
    const req = createMockRequest({ user: { id: "user-1" }, body: { id: "team-1" } });

    await TeamsController.activate(req, createMockResponse());

    expect(mockReevaluate).not.toHaveBeenCalled();
  });

  it("re-evaluates the plan when an invitation was consumed by an active membership", async () => {
    mockDbQuery.mockResolvedValue({ rows: [{ id: "user-1", removed: 1 }] });
    const req = createMockRequest({ user: { id: "user-1" }, body: { id: "team-1" } });

    await TeamsController.activate(req, createMockResponse());

    expect(mockReevaluate).toHaveBeenCalledWith("team-1");
  });
});
