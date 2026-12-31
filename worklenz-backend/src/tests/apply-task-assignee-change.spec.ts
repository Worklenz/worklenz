jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));
jest.mock("../shared/io", () => ({ IO: { emitToProjectRoom: jest.fn() } }));
jest.mock("../socket.io/commands/on-quick-assign-or-remove", () => ({ runAssignOrRemove: jest.fn() }));
jest.mock("../services/activity-logs/activity-logs.service", () => ({ insertToActivityLogs: jest.fn() }));
jest.mock("../services/notifications/notifications.service", () => ({ NotificationsService: {} }));
jest.mock("../services/external-notifications.service", () => ({ ExternalNotificationsService: {} }));

import { applyTaskAssigneeChange } from "../services/tasks/apply-task-assignee-change";
import { runAssignOrRemove } from "../socket.io/commands/on-quick-assign-or-remove";
import { insertToActivityLogs } from "../services/activity-logs/activity-logs.service";

/** \`changed\`: whether the assignment row was inserted (assign) or existed (remove). */
const fakeClient = (changed: boolean) => ({
  query: jest.fn(async (sql: string) => {
    if (sql.includes("FROM tasks_assignees")) return { rows: changed ? [{}] : [] };
    if (sql.includes("JOIN projects p")) return { rows: [{ project_id: "p1", team_id: "team-1" }] };
    return { rows: [{ user_id: "u1", name: "Member" }] };
  }),
});

const apply = (mode: "assign" | "remove", changed: boolean) => {
  const client = fakeClient(changed);
  return {
    client,
    event: applyTaskAssigneeChange(client as never, { taskId: "t1", teamMemberId: "m1", mode, actorUserId: "a1" }),
  };
};

beforeEach(() => jest.clearAllMocks());

describe("applyTaskAssigneeChange", () => {
  it.each(["assign", "remove"] as const)("%s returns an event and logs it when something changed", async mode => {
    await expect(apply(mode, true).event).resolves.toMatchObject({ taskId: "t1", teamMemberId: "m1" });
    expect(insertToActivityLogs).toHaveBeenCalledTimes(1);
  });

  it.each(["assign", "remove"] as const)("a no-op %s returns null and leaves no trace", async mode => {
    const { client, event } = apply(mode, false);
    await expect(event).resolves.toBeNull();
    expect(insertToActivityLogs).not.toHaveBeenCalled();
    expect(client.query.mock.calls.some(call => call[0].startsWith("UPDATE"))).toBe(false);
  });

  it("does not call the remove function when there is nothing to remove", async () => {
    await apply("remove", false).event;
    expect(runAssignOrRemove).not.toHaveBeenCalled();
  });
});
