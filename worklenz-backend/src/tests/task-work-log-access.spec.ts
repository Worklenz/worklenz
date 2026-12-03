/**
 * Task work log manage access — own log, Owner/Admin, or PM on that project.
 * Move destination access — same-team + VIEW_PROJECT + canUserEditTask.
 */

jest.unmock("../shared/task-work-log-access");
jest.unmock("../shared/team-permissions");

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
  },
}));

jest.mock("../shared/project-access", () => ({
  getProjectAccess: jest.fn(),
}));

jest.mock("../shared/utils", () => ({
  log_error: jest.fn(),
}));

jest.mock("../shared/project-role-permissions", () => ({
  checkProjectRolePermission: jest.fn(),
}));

jest.mock("../shared/assignee-task-scope", () => ({
  canUserEditTask: jest.fn(),
}));

import db from "../config/db";
import { getProjectAccess } from "../shared/project-access";
import { checkProjectRolePermission } from "../shared/project-role-permissions";
import { canUserEditTask } from "../shared/assignee-task-scope";
import {
  resolveTaskWorkLogManageAccess,
  resolveTimeLogMoveDestinationAccess,
} from "../shared/task-work-log-access";
import { IPassportSession } from "../interfaces/passport-session";
import { PROJECT_ROLE_PERMISSIONS } from "../shared/organization-permissions";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedGetProjectAccess = getProjectAccess as jest.MockedFunction<
  typeof getProjectAccess
>;
const mockedCheckProjectRolePermission = checkProjectRolePermission as jest.MockedFunction<
  typeof checkProjectRolePermission
>;
const mockedCanUserEditTask = canUserEditTask as jest.MockedFunction<typeof canUserEditTask>;

const session = (partial: Partial<IPassportSession>): IPassportSession =>
  partial as IPassportSession;

const LOG_ROW = {
  id: "log-1",
  task_id: "task-1",
  user_id: "owner-user",
  project_id: "project-1",
  team_id: "team-1",
};

const DEST_ROW = {
  task_id: "task-2",
  task_name: "Dest Task",
  archived: false,
  project_id: "project-2",
  project_name: "Dest Project",
  team_id: "team-1",
};

describe("resolveTaskWorkLogManageAccess", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns null when work log id or user is missing", async () => {
    expect(await resolveTaskWorkLogManageAccess("", session({ id: "u1" }))).toBeNull();
    expect(await resolveTaskWorkLogManageAccess("log-1", undefined)).toBeNull();
  });

  it("returns null when work log does not exist", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [] } as never);

    const result = await resolveTaskWorkLogManageAccess(
      "log-1",
      session({ id: "u1", team_id: "team-1" })
    );

    expect(result).toBeNull();
  });

  it("allows the log owner", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [LOG_ROW] } as never);

    const result = await resolveTaskWorkLogManageAccess(
      "log-1",
      session({ id: "owner-user", team_id: "team-1" })
    );

    expect(result?.canManage).toBe(true);
    expect(mockedGetProjectAccess).not.toHaveBeenCalled();
  });

  it("allows team Admin without being the log owner", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [LOG_ROW] } as never);

    const result = await resolveTaskWorkLogManageAccess(
      "log-1",
      session({ id: "admin-user", team_id: "team-1", is_admin: true })
    );

    expect(result?.canManage).toBe(true);
    expect(mockedGetProjectAccess).not.toHaveBeenCalled();
  });

  it("allows team Owner without being the log owner", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [LOG_ROW] } as never);

    const result = await resolveTaskWorkLogManageAccess(
      "log-1",
      session({ id: "owner", team_id: "team-1", owner: true })
    );

    expect(result?.canManage).toBe(true);
  });

  it("allows Project Manager on the log's project", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [LOG_ROW] } as never);
    mockedGetProjectAccess.mockResolvedValueOnce({
      isProjectManager: true,
    } as never);

    const result = await resolveTaskWorkLogManageAccess(
      "log-1",
      session({ id: "pm-user", team_id: "team-1" })
    );

    expect(result?.canManage).toBe(true);
    expect(mockedGetProjectAccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: "pm-user" }),
      "project-1"
    );
  });

  it("denies plain Member who is not PM and not the log owner", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [LOG_ROW] } as never);
    mockedGetProjectAccess.mockResolvedValueOnce({
      isProjectManager: false,
    } as never);

    const result = await resolveTaskWorkLogManageAccess(
      "log-1",
      session({ id: "member-user", team_id: "team-1" })
    );

    expect(result?.canManage).toBe(false);
  });

  it("denies when user team does not match log project team", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [LOG_ROW] } as never);

    const result = await resolveTaskWorkLogManageAccess(
      "log-1",
      session({ id: "other-team-user", team_id: "team-other" })
    );

    expect(result?.canManage).toBe(false);
    expect(mockedGetProjectAccess).not.toHaveBeenCalled();
  });
});

describe("resolveTimeLogMoveDestinationAccess", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("denies when destination task id or user is missing", async () => {
    const result = await resolveTimeLogMoveDestinationAccess({
      destinationTaskId: "",
      sourceTeamId: "team-1",
      user: session({ id: "u1", team_id: "team-1" }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
  });

  it("returns 404 when destination task does not exist", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [] } as never);

    const result = await resolveTimeLogMoveDestinationAccess({
      destinationTaskId: "task-missing",
      sourceTeamId: "team-1",
      user: session({ id: "u1", team_id: "team-1" }),
    });

    expect(result).toEqual({
      ok: false,
      status: 404,
      message: "Destination task was not found.",
    });
  });

  it("denies cross-team destination even when the task exists", async () => {
    mockedDb.query.mockResolvedValueOnce({
      rows: [{ ...DEST_ROW, team_id: "team-other" }],
    } as never);

    const result = await resolveTimeLogMoveDestinationAccess({
      destinationTaskId: "task-2",
      sourceTeamId: "team-1",
      user: session({ id: "u1", team_id: "team-1" }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
    expect(mockedCheckProjectRolePermission).not.toHaveBeenCalled();
  });

  it("denies archived destination tasks", async () => {
    mockedDb.query.mockResolvedValueOnce({
      rows: [{ ...DEST_ROW, archived: true }],
    } as never);

    const result = await resolveTimeLogMoveDestinationAccess({
      destinationTaskId: "task-2",
      sourceTeamId: "team-1",
      user: session({ id: "u1", team_id: "team-1" }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.message).toContain("archived");
    }
  });

  it("denies when caller lacks VIEW_PROJECT on the destination project", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [DEST_ROW] } as never);
    mockedCheckProjectRolePermission.mockResolvedValueOnce({
      allowed: false,
      roleName: "Member",
    });

    const result = await resolveTimeLogMoveDestinationAccess({
      destinationTaskId: "task-2",
      sourceTeamId: "team-1",
      user: session({ id: "u1", team_id: "team-1" }),
    });

    expect(result.ok).toBe(false);
    expect(mockedCheckProjectRolePermission).toHaveBeenCalledWith(
      "u1",
      "project-2",
      PROJECT_ROLE_PERMISSIONS.VIEW_PROJECT,
      undefined
    );
    expect(mockedCanUserEditTask).not.toHaveBeenCalled();
  });

  it("denies when caller cannot edit the destination task", async () => {
    mockedDb.query.mockResolvedValueOnce({ rows: [DEST_ROW] } as never);
    mockedCheckProjectRolePermission.mockResolvedValueOnce({
      allowed: true,
      roleName: "Member",
    });
    mockedCanUserEditTask.mockResolvedValueOnce(false);

    const result = await resolveTimeLogMoveDestinationAccess({
      destinationTaskId: "task-2",
      sourceTeamId: "team-1",
      user: session({ id: "u1", team_id: "team-1" }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
  });

  it("allows a same-team destination the caller can view and edit", async () => {
    const txClient = { query: jest.fn().mockResolvedValue({ rows: [DEST_ROW] }) };
    mockedCheckProjectRolePermission.mockResolvedValueOnce({
      allowed: true,
      roleName: "Member",
    });
    mockedCanUserEditTask.mockResolvedValueOnce(true);

    const result = await resolveTimeLogMoveDestinationAccess({
      destinationTaskId: "task-2",
      sourceTeamId: "team-1",
      user: session({ id: "u1", team_id: "team-1" }),
      client: txClient as never,
    });

    expect(result).toEqual({
      ok: true,
      destination: {
        task_id: "task-2",
        project_id: "project-2",
        team_id: "team-1",
        task_name: "Dest Task",
        project_name: "Dest Project",
        location_label: "Dest Project / Dest Task",
      },
    });
    expect(txClient.query).toHaveBeenCalled();
    expect(mockedDb.query).not.toHaveBeenCalled();
    expect(mockedCheckProjectRolePermission).toHaveBeenCalledWith(
      "u1",
      "project-2",
      PROJECT_ROLE_PERMISSIONS.VIEW_PROJECT,
      txClient
    );
    expect(mockedCanUserEditTask).toHaveBeenCalledWith(
      "u1",
      "task-2",
      expect.objectContaining({ id: "u1" }),
      txClient
    );
  });
});
