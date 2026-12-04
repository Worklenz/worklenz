jest.mock("../services/notifications/notifications.service", () => ({
  NotificationsService: {
    createTaskUpdate: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
    pool: { connect: jest.fn() },
  },
}));

jest.mock("../shared/utils", () => ({
  log_error: jest.fn(),
}));

import { NotificationsService } from "../services/notifications/notifications.service";
import { notifyRecurringTaskAssignees } from "../cron_jobs/recurring-tasks";
import { log_error } from "../shared/utils";

describe("notifyRecurringTaskAssignees", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("sends ASSIGN notifications for each assignee", async () => {
    await notifyRecurringTaskAssignees([
      {
        reporterId: "reporter-1",
        taskId: "task-1",
        userId: "user-1",
        teamId: "team-1",
      },
      {
        reporterId: "reporter-1",
        taskId: "task-1",
        userId: "user-2",
        teamId: "team-1",
      },
    ]);

    expect(NotificationsService.createTaskUpdate).toHaveBeenCalledTimes(2);
    expect(NotificationsService.createTaskUpdate).toHaveBeenNthCalledWith(
      1,
      "ASSIGN",
      "reporter-1",
      "task-1",
      "user-1",
      "team-1"
    );
    expect(NotificationsService.createTaskUpdate).toHaveBeenNthCalledWith(
      2,
      "ASSIGN",
      "reporter-1",
      "task-1",
      "user-2",
      "team-1"
    );
  });

  it("continues notifying remaining assignees when one notification fails", async () => {
    (NotificationsService.createTaskUpdate as jest.Mock)
      .mockRejectedValueOnce(new Error("notify failed"))
      .mockResolvedValueOnce(undefined);

    await notifyRecurringTaskAssignees([
      {
        reporterId: "reporter-1",
        taskId: "task-1",
        userId: "user-1",
        teamId: "team-1",
      },
      {
        reporterId: "reporter-1",
        taskId: "task-1",
        userId: "user-2",
        teamId: "team-1",
      },
    ]);

    expect(log_error).toHaveBeenCalled();
    expect(NotificationsService.createTaskUpdate).toHaveBeenCalledTimes(2);
  });
});
