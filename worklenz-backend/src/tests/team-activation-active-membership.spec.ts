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
    expect(sql).toMatch(/SELECT 1 FROM team_members WHERE team_id = \$1 AND user_id = \$2 AND active = TRUE/);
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
