import TasksController from "../controllers/tasks-controller";
import db from "../config/db";
import { NotificationsService } from "../services/notifications/notifications.service";
import * as auditLogService from "../services/audit-log.service";
import * as activityLogService from "../services/activity-logs/activity-logs.service";
import { IO } from "../shared/io";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn(), pool: { connect: jest.fn() } },
}));

describe("TasksController.create", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("notifies assignees about the task that was created", async () => {
    const notify = jest.spyOn(NotificationsService, "createTaskUpdate").mockImplementation((async () => undefined) as never);
    // create_task returns the task form's view model.
    (db.query as jest.Mock).mockResolvedValue({
      rows: [{ task: { task: { id: "task-1" }, assignees: [{ user_id: "user-2", team_id: "team-1" }] } }],
    });
    const res: any = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };

    await TasksController.create({ body: { name: "A" }, user: { id: "user-1", team_id: "team-1" } } as any, res);

    expect(notify).toHaveBeenCalledWith("ASSIGN", "user-1", "task-1", "user-2", "team-1");
  });

  it("attributes task creation to the task project's organization and team", async () => {
    const audit = jest.spyOn(auditLogService, "logAuditEvent").mockImplementation(() => undefined);
    (db.query as jest.Mock)
      .mockResolvedValueOnce({ rows: [{ task: { task: { id: "task-1" }, assignees: [] } }] })
      .mockResolvedValueOnce({ rows: [{ organization_id: "target-org", team_id: "target-team" }] });
    const res: any = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };

    await TasksController.create({
      body: { name: "A" },
      user: { id: "user-1", organization_id: "caller-org", team_id: "caller-team" },
    } as any, res);

    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: "target-org",
      teamId: "target-team",
      eventType: "task_created",
    }));
  });

  it("records each bulk-deleted task against its project's organization and team", async () => {
    const audit = jest.spyOn(auditLogService, "logAuditEvent").mockImplementation(() => undefined);
    jest.spyOn(activityLogService, "insertToActivityLogs").mockResolvedValue(undefined);
    jest.spyOn(IO, "emitToProjectRoom").mockImplementation(() => undefined);
    const row = {
      id: "task-1",
      name: "Target task",
      project_id: "project-1",
      team_id: "target-team",
      organization_id: "target-org",
    };
    (db.connect as jest.Mock).mockResolvedValue({
      query: jest.fn(async (sql: string) => ({ rows: sql.includes("FOR UPDATE OF t") ? [row] : [] })),
      release: jest.fn(),
    });
    const res: any = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };

    await TasksController.bulkDelete({
      body: { tasks: [{ id: "task-1" }] },
      query: { project: "project-1" },
      user: { id: "user-1", organization_id: "caller-org", team_id: "caller-team" },
    } as any, res);

    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: "target-org",
      teamId: "target-team",
      eventType: "task_deleted",
      description: 'Deleted task "Target task"',
    }));
  });
});
