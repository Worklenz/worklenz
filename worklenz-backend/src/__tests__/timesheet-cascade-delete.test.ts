/**
 * S3: deleting a task or project is never blocked by a locked week, but when approvals are on the
 * logs about to be deleted are recorded as a logs_deleted event first. Approvals off: no extra query.
 */
const mockCalls: Array<{ sql: string; params: unknown[] }> = [];
let mockOn = true;

const mockQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
  mockCalls.push({ sql, params });
  if (sql.includes("JOIN timesheet_settings ts ON")) return { rows: mockOn ? [{ organization_id: "org-1" }] : [] };
  if (sql.includes("FROM timesheet_settings")) return { rows: [{ enabled: true, lock_approved: true, week_start_day: 6 }] };
  if (sql.includes("INSERT INTO timesheet_events")) return { rows: [{ id: "event-1" }] };
  if (sql.includes("SELECT t.id, t.project_id, p.team_id, t.name")) return { rows: [{ id: "task-1", project_id: "project-1", team_id: "team-1", name: "T", timesheets_on: mockOn }] };
  if (sql.includes("SELECT t.id, t.name, t.project_id, p.team_id")) return { rows: [{ id: "task-1", project_id: "project-1", team_id: "team-1", name: "T", timesheets_on: mockOn }] };
  if (sql.includes("FROM projects")) return { rows: [{ id: "project-1", name: "P", color_code: "#fff" }] };
  return { rows: [] };
});

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: (...args: [string, unknown[]?]) => mockQuery(...args), connect: jest.fn() },
}));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { in: jest.fn().mockReturnThis(), emit: jest.fn() } }));

import TasksController from "../controllers/tasks-controller";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

const user = { id: "user-1", team_id: "team-1", socket_id: "s1" };
const index = (needle: string) => mockCalls.findIndex(c => c.sql.includes(needle));
const eventCalls = () => mockCalls.filter(c => c.sql.includes("INSERT INTO timesheet_events"));

describe("deleting a task with logs in a locked week", () => {
  beforeEach(() => {
    mockCalls.length = 0;
    mockOn = true;
  });

  it("deleteById: the delete succeeds and logs_deleted is written BEFORE it, covering subtasks", async () => {
    const res = createMockResponse();
    await TasksController.deleteById(createMockRequest({ user, params: { id: "task-1" } }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    const event = index("INSERT INTO timesheet_events");
    const del = index("DELETE\n               FROM tasks");
    expect(event).toBeGreaterThan(-1);
    expect(del).toBeGreaterThan(event);
    expect(mockCalls[event].sql).toContain("WITH RECURSIVE doomed_tasks");
    expect(mockCalls[event].sql).toContain("'logs_deleted'");
    expect(mockCalls[event].params).toEqual([["task-1"], "user-1"]);
  });

  it("deleteById with approvals off: same response, no timesheet_events query", async () => {
    mockOn = false;
    const res = createMockResponse();
    await TasksController.deleteById(createMockRequest({ user, params: { id: "task-1" } }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(eventCalls()).toEqual([]);
    // approvals off: nothing about timesheets runs except the column folded into the task lookup
    expect(mockCalls.filter(c => /timesheet/.test(c.sql) && !c.sql.includes("AS timesheets_on"))).toEqual([]);
  });

  it("bulk delete: the event is written before bulk_delete_tasks runs", async () => {
    const res = createMockResponse();
    await TasksController.bulkDelete(
      createMockRequest({ user, body: { tasks: [{ id: "task-1" }] }, query: { project: "project-1" } }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(eventCalls()).toHaveLength(1);
    expect(index("INSERT INTO timesheet_events")).toBeLessThan(index("bulk_delete_tasks"));
  });
});
