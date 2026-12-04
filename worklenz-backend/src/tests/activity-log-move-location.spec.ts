/**
 * Move activity labels must not disclose project/task names without VIEW_PROJECT.
 */

jest.unmock("../shared/activity-log-move-location");

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

jest.mock("../shared/project-role-permissions", () => ({
  checkProjectRolePermission: jest.fn(),
}));

jest.mock("../shared/assignee-task-scope", () => ({
  canUserAccessTaskDetail: jest.fn(),
}));

import db from "../config/db";
import { checkProjectRolePermission } from "../shared/project-role-permissions";
import { canUserAccessTaskDetail } from "../shared/assignee-task-scope";
import { resolveAuthorizedMoveLocation } from "../shared/activity-log-move-location";
import { PROJECT_ROLE_PERMISSIONS } from "../shared/organization-permissions";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedCheck = checkProjectRolePermission as jest.MockedFunction<
  typeof checkProjectRolePermission
>;
const mockedCanAccessTask = canUserAccessTaskDetail as jest.MockedFunction<
  typeof canUserAccessTaskDetail
>;

const TASK_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const PROJECT_ID = "11111111-2222-3333-4444-555555555555";

describe("resolveAuthorizedMoveLocation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns null for missing user or non-uuid legacy plaintext labels", async () => {
    expect(await resolveAuthorizedMoveLocation(TASK_ID, undefined)).toBeNull();
    expect(await resolveAuthorizedMoveLocation("Secret Project / Task", "u1")).toBeNull();
    expect(mockedDb.query).not.toHaveBeenCalled();
  });

  it("returns null when the viewer lacks VIEW_PROJECT on the related project", async () => {
    mockedDb.query.mockResolvedValueOnce({
      rows: [{ task_name: "Dest Task", project_name: "Dest Project", project_id: PROJECT_ID }],
    } as never);
    mockedCheck.mockResolvedValueOnce({ allowed: false, roleName: "Member" });

    expect(await resolveAuthorizedMoveLocation(TASK_ID, "u1")).toBeNull();
    expect(mockedCheck).toHaveBeenCalledWith(
      "u1",
      PROJECT_ID,
      PROJECT_ROLE_PERMISSIONS.VIEW_PROJECT
    );
  });

  it("returns null when the viewer has VIEW_PROJECT but lacks task-level access (assignee scope)", async () => {
    mockedDb.query.mockResolvedValueOnce({
      rows: [{ task_name: "Dest Task", project_name: "Dest Project", project_id: PROJECT_ID }],
    } as never);
    mockedCheck.mockResolvedValueOnce({ allowed: true, roleName: "Member" });
    mockedCanAccessTask.mockResolvedValueOnce(false);

    expect(await resolveAuthorizedMoveLocation(TASK_ID, "u1")).toBeNull();
    expect(mockedCanAccessTask).toHaveBeenCalledWith("u1", TASK_ID, undefined);
  });

  it("returns Project / Task when the viewer may VIEW_PROJECT and access the task", async () => {
    mockedDb.query.mockResolvedValueOnce({
      rows: [{ task_name: "Dest Task", project_name: "Dest Project", project_id: PROJECT_ID }],
    } as never);
    mockedCheck.mockResolvedValueOnce({ allowed: true, roleName: "Member" });
    mockedCanAccessTask.mockResolvedValueOnce(true);

    expect(await resolveAuthorizedMoveLocation(TASK_ID, "u1")).toBe("Dest Project / Dest Task");
  });
});
