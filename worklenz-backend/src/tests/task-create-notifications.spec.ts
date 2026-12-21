import TasksController from "../controllers/tasks-controller";
import db from "../config/db";
import { NotificationsService } from "../services/notifications/notifications.service";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

describe("TasksController.create", () => {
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
});
