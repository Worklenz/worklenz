jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/ensure-workspace", () => ({ ensureWorkspace: jest.fn(async () => "team-1") }));
jest.mock("../services/notifications/notifications.service", () => ({
  NotificationsService: { sendTeamMembersInvitations: jest.fn(), createNotification: jest.fn() },
}));

import db from "../config/db";
import { ensureWorkspace } from "../shared/ensure-workspace";
import OnboardingController from "../controllers/onboarding-controller";

const query = db.query as jest.Mock;
const makeRes = () => {
  const res: any = { body: undefined };
  res.status = () => res;
  res.send = (body: unknown) => ((res.body = body), res);
  return res;
};
const makeReq = () => ({ body: { team_name: "Mine", project_name: "P", template_id: "tpl" }, user: { id: "u-1" } }) as any;

beforeEach(() => {
  query.mockReset();
  jest.mocked(ensureWorkspace).mockClear();
});

describe("account setup by someone who does not own the team", () => {
  it.each([
    ["wizard", () => OnboardingController.setup],
    ["template", () => OnboardingController.setupAccountFromTemplate],
  ])("is refused on the %s path without writing anything", async (_name, handler) => {
    query.mockResolvedValue({ rows: [], rowCount: 0 }); // the ownership lookup finds nothing

    const res = makeRes();
    await handler()(makeReq(), res);

    expect(res.body.done).toBe(false);
    expect(res.body.message).toBe("Only the workspace owner can run account setup.");
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe("account setup with a project name the database would refuse", () => {
  it.each([
    ["wizard", () => OnboardingController.setup],
    ["template", () => OnboardingController.setupAccountFromTemplate],
  ])("is refused on the %s path before a workspace is created", async (_name, handler) => {
    const req = makeReq();
    req.body.project_name = "x".repeat(101);
    const res = makeRes();
    await handler()(req, res);

    expect(res.body).toMatchObject({ done: false, message: "Project name must be 100 characters or fewer." });
    expect(ensureWorkspace).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("accepts exactly 100 characters", async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 });
    const req = makeReq();
    req.body.project_name = "x".repeat(100);
    await OnboardingController.setup(req, makeRes());
    expect(ensureWorkspace).toHaveBeenCalled();
  });
});
