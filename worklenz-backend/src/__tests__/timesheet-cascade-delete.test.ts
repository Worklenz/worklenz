/**
 * S3: deleting a task or project is never blocked by a locked week. When approvals are on, the logs
 * about to be deleted are counted BEFORE the delete and the logs_deleted event is written only AFTER
 * the delete succeeds. A failed delete writes no event. Approvals off: no extra query.
 */
const mockCalls: Array<{ sql: string; params: unknown[] }> = [];
let mockOn = true;
let mockFailOn: string | null = null;

const mockQuery = jest.fn(async (sql: string, params: unknown[] = []) => {
  mockCalls.push({ sql, params });
  if (mockFailOn && sql.includes(mockFailOn)) throw new Error("delete failed");
  if (sql.includes("JOIN timesheet_settings ts ON")) return { rows: mockOn ? [{ organization_id: "org-1" }] : [] };
  if (sql.includes("FROM timesheet_settings")) return { rows: [{ enabled: true, lock_approved: true, week_start_day: 6 }] };
  if (sql.includes("AS timesheet_id")) return { rows: [{ timesheet_id: "ts-1", logs: 3, seconds: "10800" }] };
  if (sql.includes("INSERT INTO timesheet_events")) return { rows: [{ id: "event-1" }] };
  if (sql.includes("SELECT t.id, t.project_id, p.team_id, t.name")) return { rows: [{ id: "task-1", project_id: "project-1", team_id: "team-1", name: "T", timesheets_on: mockOn }] };
  if (sql.includes("SELECT t.id, t.name, t.project_id, p.team_id")) return { rows: [{ id: "task-1", name: "T", project_id: "project-1", team_id: "team-1", timesheets_on: mockOn }] };
  if (sql.includes("SELECT name, color_code")) return { rows: [{ name: "P", color_code: "#fff", timesheets_on: mockOn }] };
  return { rows: [] };
});

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: (...args: [string, unknown[]?]) => mockQuery(...args), connect: jest.fn() },
}));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { in: jest.fn().mockReturnThis(), emit: jest.fn() } }));
jest.mock("../services/activity-logging.service", () => ({ ActivityLoggingService: { logProjectDeleted: jest.fn() } }));
jest.mock("../services/audit-log.service", () => ({ actorFromSessionUser: jest.fn(() => ({ id: "actor" })), logAuditEvent: jest.fn() }));

import TasksController from "../controllers/tasks-controller";
import ProjectsManageController from "../controllers/projects/projects-manage-controller";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

const user = { id: "user-1", team_id: "team-1", socket_id: "s1" };
const index = (needle: string) => mockCalls.findIndex(c => c.sql.includes(needle));
const eventCalls = () => mockCalls.filter(c => c.sql.includes("INSERT INTO timesheet_events"));
const findCalls = () => mockCalls.filter(c => c.sql.includes("AS timesheet_id"));
const EVENT_COMMENT = "3 time log(s), 10800 seconds, deleted with their task or project";

const deleteTask = async () => {
  const res = createMockResponse();
  await TasksController.deleteById(createMockRequest({ user, params: { id: "task-1" } }), res);
  return res;
};
const bulkDelete = async () => {
  const res = createMockResponse();
  await TasksController.bulkDelete(createMockRequest({ user, body: { tasks: [{ id: "task-1" }] }, query: { project: "project-1" } }), res);
  return res;
};
const deleteProject = async () => {
  const res = createMockResponse();
  await ProjectsManageController.deleteById(createMockRequest({ user, params: { id: "project-1" } }), res);
  return res;
};

beforeEach(() => {
  mockCalls.length = 0;
  mockOn = true;
  mockFailOn = null;
});

describe("deleting a task with logs in a locked week", () => {
  it("deleteById: the delete succeeds; logs are counted before it and the event is written after it", async () => {
    const res = await deleteTask();
    expect(res.status).toHaveBeenCalledWith(200);
    const find = index("AS timesheet_id");
    const del = index("DELETE\n               FROM tasks");
    const event = index("INSERT INTO timesheet_events");
    expect(find).toBeGreaterThan(-1);
    expect(del).toBeGreaterThan(find);
    expect(event).toBeGreaterThan(del);
    expect(mockCalls[find].sql).toContain("WITH RECURSIVE doomed_tasks");
    expect(mockCalls[find].params).toEqual([["task-1"]]);
    expect(mockCalls[event].sql).toContain("'logs_deleted'");
    expect(mockCalls[event].params).toEqual(["ts-1", "user-1", EVENT_COMMENT]);
  });

  it("deleteById: a failed delete writes no event", async () => {
    mockFailOn = "DELETE\n               FROM tasks";
    const res = await deleteTask();
    expect(res.body.done).toBe(false); // the error handler answered
    expect(findCalls()).toHaveLength(1);
    expect(eventCalls()).toEqual([]);
  });

  it("deleteById with approvals off: same response, nothing counted, no event", async () => {
    mockOn = false;
    const res = await deleteTask();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(findCalls()).toEqual([]);
    expect(eventCalls()).toEqual([]);
    // nothing about timesheets runs except the column folded into the task lookup
    expect(mockCalls.filter(c => /timesheet/.test(c.sql) && !c.sql.includes("AS timesheets_on"))).toEqual([]);
  });

  it("bulk delete: counted before bulk_delete_tasks, event written after it", async () => {
    const res = await bulkDelete();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(index("AS timesheet_id")).toBeLessThan(index("bulk_delete_tasks"));
    expect(index("INSERT INTO timesheet_events")).toBeGreaterThan(index("bulk_delete_tasks"));
    expect(eventCalls()).toHaveLength(1);
  });

  it("bulk delete: a failed delete writes no event", async () => {
    mockFailOn = "bulk_delete_tasks";
    const res = await bulkDelete();
    expect(res.body.done).toBe(false); // the error handler answered
    expect(eventCalls()).toEqual([]);
  });
});

describe("deleting a project with logs in a locked week", () => {
  it("counts before the deletes and writes the event after the project is deleted", async () => {
    const res = await deleteProject();
    expect(res.status).toHaveBeenCalledWith(200);
    const find = index("AS timesheet_id");
    const delTasks = index("DELETE FROM tasks WHERE project_id");
    const delProject = index("DELETE FROM projects");
    const event = index("INSERT INTO timesheet_events");
    expect(find).toBeGreaterThan(-1);
    expect(delTasks).toBeGreaterThan(find);
    expect(delProject).toBeGreaterThan(delTasks);
    expect(event).toBeGreaterThan(delProject);
    expect(mockCalls[event].params).toEqual(["ts-1", "user-1", EVENT_COMMENT]);
  });

  it("a failed delete writes no event", async () => {
    mockFailOn = "DELETE FROM projects";
    const res = await deleteProject();
    expect(res.body.done).toBe(false); // the error handler answered
    expect(eventCalls()).toEqual([]);
  });

  it("a failed task delete (the first delete) writes no event either", async () => {
    mockFailOn = "DELETE FROM tasks WHERE project_id";
    await deleteProject();
    expect(eventCalls()).toEqual([]);
  });

  it("approvals off: nothing counted, no event", async () => {
    mockOn = false;
    const res = await deleteProject();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(findCalls()).toEqual([]);
    expect(eventCalls()).toEqual([]);
  });
});
