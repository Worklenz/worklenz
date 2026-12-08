import jwt from "jsonwebtoken";
import SlackController, { verifySlackInstallState } from "../controllers/slack-controller";
import { SlackService } from "../services/slack.service";
import db from "../config/db";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../services/slack.service", () => ({
  SlackService: { connectWorkspace: jest.fn(), getChannelConfigsByProject: jest.fn() },
}));
jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

const admin = { id: "user-1", organization_id: "org-1", owner: false, is_admin: true } as never;
const member = { id: "user-2", organization_id: "org-1", owner: false, is_admin: false } as never;

describe("Slack install state", () => {
  const originalSecret = process.env.SESSION_SECRET;
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-secret";
    process.env.SLACK_CLIENT_ID = "client";
  });
  afterAll(() => {
    process.env.SESSION_SECRET = originalSecret;
  });

  const issueState = async (user = admin) => {
    const res = createMockResponse();
    await SlackController.getInstallUrl(createMockRequest({ user }), res);
    return { res, state: new URL((res.body as { url: string }).url).searchParams.get("state") };
  };

  it("does not give members an install URL", async () => {
    const res = createMockResponse();
    await SlackController.getInstallUrl(createMockRequest({ user: member }), res);
    expect(res.statusCode).toBe(403);
  });

  it("signs the state instead of exposing the organization id", async () => {
    const { state } = await issueState();
    expect(state).not.toBe("org-1");
    expect(verifySlackInstallState(state, admin)).toBe("org-1");
  });

  it("rejects a bare organization id, a forged state, or another user's state", async () => {
    const { state } = await issueState();
    expect(verifySlackInstallState("org-1", admin)).toBeNull();
    const forged = jwt.sign({ purpose: "slack-install", organization_id: "org-1", user_id: "user-1" }, "wrong");
    expect(verifySlackInstallState(forged, admin)).toBeNull();
    expect(verifySlackInstallState(state, { ...(admin as object), id: "someone-else" } as never)).toBeNull();
    expect(verifySlackInstallState(state, undefined)).toBeNull();
  });

  it("does not connect a workspace when the callback state is the organization id", async () => {
    const res = createMockResponse();
    await SlackController.oauthCallback(createMockRequest({ user: admin, query: { code: "code", state: "org-1" } }), res);
    expect(SlackService.connectWorkspace).not.toHaveBeenCalled();
    expect(String(res.body)).toContain("SLACK_AUTH_ERROR");
  });
});

describe("project channel configs", () => {
  it("returns the camelCase shape the frontend reads", async () => {
    (db.query as jest.Mock).mockResolvedValueOnce({ rows: [{ id: "project-1" }] });
    (SlackService.getChannelConfigsByProject as jest.Mock).mockResolvedValueOnce([
      { id: "c1", project_id: "p", slack_channel_id: "s1", channel_name: "general", notification_types: ["task_created"], is_active: false },
    ]);
    const res = createMockResponse();
    await SlackController.getProjectChannelConfigs(
      createMockRequest({ user: { team_id: "team" }, params: { projectId: "11111111-2222-4333-8444-555555555555" } }),
      res,
    );
    expect(res.body.body).toEqual([
      { id: "c1", projectId: "p", slackChannelId: "s1", slackChannelName: "general", notificationTypes: ["task_created"], isActive: false },
    ]);
  });
});
