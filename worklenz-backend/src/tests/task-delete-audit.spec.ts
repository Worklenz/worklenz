jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn() },
}));
jest.mock("../services/audit-log.service", () => ({
  __esModule: true,
  actorFromSessionUser: jest.fn(() => ({ userId: "u1", name: "User" })),
  logAuditEvent: jest.fn(),
}));
jest.mock("../services/activity-logs/activity-logs.service", () => ({
  __esModule: true,
  insertToActivityLogs: jest.fn(),
}));

import db from "../config/db";
import TasksController from "../controllers/tasks-controller";
import { logAuditEvent } from "../services/audit-log.service";
import { insertToActivityLogs } from "../services/activity-logs/activity-logs.service";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as unknown as { query: jest.Mock; connect: jest.Mock };
const task = { id: "t1", name: "Task one", project_id: "p1", team_id: "team-1", organization_id: "org-1" };

describe("task deletion audit events", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(TasksController, "notifyProjectUpdates").mockImplementation(() => undefined as any);
  });

  it("deleteById records nothing when another request already removed the row", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([task]))
      .mockResolvedValueOnce(createQueryResult([]));

    await TasksController.deleteById(createMockRequest({ params: { id: "t1" } }), createMockResponse());

    expect(logAuditEvent).not.toHaveBeenCalled();
    expect(insertToActivityLogs).not.toHaveBeenCalled();
  });

  it("deleteById records the deletion when this request removed the row", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([task]))
      .mockResolvedValueOnce(createQueryResult([{ id: "t1" }]));

    await TasksController.deleteById(createMockRequest({ params: { id: "t1" } }), createMockResponse());

    expect(logAuditEvent).toHaveBeenCalledTimes(1);
  });

  it("bulkDelete audits only the rows it locked, inside one transaction", async () => {
    const query = jest.fn(async (sql: string) =>
      createQueryResult(sql.includes("FOR UPDATE OF t") ? [task] : []),
    );
    const release = jest.fn();
    mockedDb.connect.mockResolvedValue({ query, release });

    await TasksController.bulkDelete(
      createMockRequest({ body: { tasks: [{ id: "t1" }, { id: "already-gone" }] } }),
      createMockResponse(),
    );

    const statements = query.mock.calls.map(([sql]) => sql.trim().split(/\s+/).slice(0, 2).join(" "));
    expect(statements).toEqual(["BEGIN", "SELECT t.id,", "SELECT bulk_delete_tasks($1)", "COMMIT"]);
    expect(logAuditEvent).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalled();
  });
});
