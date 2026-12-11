// Removing a member from a project must also delete that member's personal Roadmap tabs in the
// project, and nothing else (#2610). The deletion rules themselves are covered in
// roadmap-layouts-and-views.spec.ts; this pins that the removal endpoint actually calls them, with the
// removed member's id and the project id, and only after the member row is gone.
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

  it("deletes the removed member's personal Roadmap views for that project after removing them", async () => {
    const order: string[] = [];
    const cleanup = jest.spyOn(roadmapLayouts, "deletePersonalRoadmapViews").mockImplementation(async () => {
      order.push("cleanup");
    });
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/remove_project_member/.test(sql)) {
        order.push("remove");
        return createQueryResult([{ res: { project_id: PROJECT_ID, member_user_id: REMOVED_USER_ID } }]);
      }
      return createQueryResult([]);
    });

    const res = createMockResponse();
    await ProjectMembersController.deleteById(request(), res);

    expect(res.statusCode).toBe(200);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledWith(REMOVED_USER_ID, [PROJECT_ID]);
    expect(order).toEqual(["remove", "cleanup"]);
    expect(removeSql(mockedQuery.mock.calls)).toBeGreaterThanOrEqual(0);
  });

  it("does not delete anything when the removal did not report a project", async () => {
    const cleanup = jest.spyOn(roadmapLayouts, "deletePersonalRoadmapViews").mockResolvedValue(undefined);
    mockedQuery.mockImplementation(async (sql: string) =>
      /remove_project_member/.test(sql) ? createQueryResult([{ res: {} }]) : createQueryResult([])
    );

    const res = createMockResponse();
    await ProjectMembersController.deleteById(request(), res);

    expect(res.statusCode).toBe(200);
    expect(cleanup).not.toHaveBeenCalled();
  });
});
