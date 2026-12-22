// Removing a member from a project deletes their personal Roadmap tabs in that project (#2610).
// The cleanup lives inside the remove_project_member SQL function so it commits atomically with the
// removal; this pins that the endpoint no longer does a separate, non-atomic delete afterwards.
jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/team-seat-lock", () => ({
  __esModule: true,
  withTeamSeatLock: async (_teamId: string, fn: () => Promise<unknown>) => fn(),
}));
jest.mock("../shared/paddle-utils", () => ({ __esModule: true, checkTeamSubscriptionStatus: jest.fn() }));
jest.mock("../shared/io", () => ({
  IO: { emitToProjectRoom: jest.fn(), getSocketById: jest.fn(), emit: jest.fn() },
}));
jest.mock("../shared/pm-lifecycle", () => ({
  __esModule: true,
  emitProjectPermissionChanged: jest.fn(),
}));
jest.mock("../services/notifications/notifications.service", () => ({
  __esModule: true,
  NotificationsService: { sendNotification: jest.fn() },
}));
jest.mock("../services/team-member-audit.service", () => ({
  __esModule: true,
  captureTeamMember: async () => null,
  getProjectMemberLabelsById: async () => null,
  logProjectMemberAdded: () => undefined,
  logProjectMemberRemoved: () => undefined,
  logTeamEvent: () => undefined,
  logTeamMemberEvent: () => undefined,
  logTeamMemberChanges: () => undefined,
}));

import db from "../config/db";
import ProjectMembersController from "../controllers/project-members-controller";
import * as roadmapLayouts from "../shared/roadmap-layouts";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const PROJECT_ID = "550e8400-e29b-41d4-a716-446655440000";
const REMOVED_USER_ID = "user-removed";
const mockedQuery = db.query as jest.Mock;

describe("ProjectMembersController.deleteById and personal Roadmap views", () => {
  const removeSql = (calls: unknown[][]) => calls.findIndex(([sql]) => /remove_project_member/.test(sql as string));

  const request = () =>
    createMockRequest({
      params: { id: "project-member-1" },
      query: {},
      body: {},
      user: { id: "actor", team_id: "team-1", name: "Actor", owner: true },
    });

  it("removes the member through remove_project_member only; Roadmap cleanup lives in that SQL function", async () => {
    mockedQuery.mockImplementation(async (sql: string) =>
      /remove_project_member/.test(sql)
        ? createQueryResult([{ res: { project_id: PROJECT_ID, member_user_id: REMOVED_USER_ID } }])
        : createQueryResult([])
    );

    const res = createMockResponse();
    await ProjectMembersController.deleteById(request(), res);

    expect(res.statusCode).toBe(200);
    expect(removeSql(mockedQuery.mock.calls)).toBeGreaterThanOrEqual(0);
    expect(mockedQuery.mock.calls.some(([sql]) => /DELETE FROM project_saved_views/.test(sql as string))).toBe(false);
  });
});
