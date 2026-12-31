// FR-11: every phase write announces PROJECT_PHASES_UPDATED to the project room, once, after the
// write has committed, with ids and an action only. Both controllers that write phases are covered.
import fs from "fs";
import path from "path";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/io", () => ({
  IO: { emitToProjectRoom: jest.fn(), getInstance: jest.fn() },
}));
jest.mock("../services/roadmap/roadmap-export-runner", () => ({
  RoadmapExportBusyError: class RoadmapExportBusyError extends Error {},
  runRoadmapExport: jest.fn(),
}));

import db from "../config/db";
import { IO } from "../shared/io";
import GanttController from "../controllers/gantt-controller";
import TaskPhasesController from "../controllers/task-phases-controller";
import { SocketEvents } from "../socket.io/events";
import { emitProjectPhasesUpdated, phaseEditAction } from "../shared/project-phase-events";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const query = db.query as jest.Mock;
const emit = IO.emitToProjectRoom as jest.Mock;

const PROJECT = "project-1";
const PHASE = "phase-1";
const EVENT = SocketEvents.PROJECT_PHASES_UPDATED;

const ok = (rows: unknown[] = [{ id: PHASE }]) => Promise.resolve({ rows, rowCount: rows.length });

beforeEach(() => {
  query.mockReset();
  emit.mockReset();
});

describe("emitProjectPhasesUpdated", () => {
  it("sends only ids and an action: no name, no colour", () => {
    emitProjectPhasesUpdated(PROJECT, "recolored", PHASE);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(PROJECT, EVENT, {
      project_id: PROJECT,
      action: "recolored",
      phase_id: PHASE,
    });
    const payload = emit.mock.calls[0][2];
    expect(Object.keys(payload).sort()).toEqual(["action", "phase_id", "project_id"]);
  });

  it("leaves phase_id out when there is none (reorder)", () => {
    emitProjectPhasesUpdated(PROJECT, "reordered");
    expect(emit.mock.calls[0][2]).toEqual({ project_id: PROJECT, action: "reordered" });
  });

  it("sends nothing without a project, and never throws if the socket layer does", () => {
    emitProjectPhasesUpdated(undefined, "created");
    expect(emit).not.toHaveBeenCalled();
    emit.mockImplementationOnce(() => {
      throw new Error("socket down");
    });
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => emitProjectPhasesUpdated(PROJECT, "created", PHASE)).not.toThrow();
    spy.mockRestore();
  });

  it("names one action for an edit that touches several things", () => {
    expect(phaseEditAction({ name: true })).toBe("renamed");
    expect(phaseEditAction({ color: true })).toBe("recolored");
    expect(phaseEditAction({ dates: true })).toBe("updated");
    expect(phaseEditAction({ name: true, color: true })).toBe("updated");
    expect(phaseEditAction({})).toBe("updated");
  });
});

describe("task-phases controller (Task List, Board, phase settings)", () => {
  const req = (over: Record<string, unknown> = {}) =>
    createMockRequest({ query: { id: PROJECT }, params: { id: PHASE }, ...over });

  it("create: one 'created' event", async () => {
    query.mockReturnValue(ok([{ id: PHASE, name: "New", color_code: "#fbc84c" }]));
    await TaskPhasesController.create(req({ body: { name: "New" } }), createMockResponse());
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(PROJECT, EVENT, { project_id: PROJECT, action: "created", phase_id: PHASE });
  });

  it("rename: one 'renamed' event", async () => {
    query.mockReturnValue(ok([{ id: PHASE, name: "Renamed" }]));
    await TaskPhasesController.update(req({ body: { name: "Renamed" } }), createMockResponse());
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][2]).toEqual({ project_id: PROJECT, action: "renamed", phase_id: PHASE });
  });

  it("a date edit is 'updated', and a refused edit (no row updated) sends nothing", async () => {
    query.mockReturnValue(ok([{ id: PHASE }]));
    await TaskPhasesController.update(req({ body: { start_date: "2026-01-01" } }), createMockResponse());
    expect(emit.mock.calls[0][2].action).toBe("updated");

    emit.mockReset();
    query.mockReset().mockReturnValue(ok([]));
    await TaskPhasesController.update(req({ body: { name: "x" } }), createMockResponse());
    expect(emit).not.toHaveBeenCalled();
  });

  it("recolour: one 'recolored' event, and none if no phase matched", async () => {
    query.mockReturnValue(ok([{ id: PHASE, color_code: "#112233" }]));
    await TaskPhasesController.updateColor(req({ body: { color_code: "#112233" } }), createMockResponse());
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][2]).toEqual({ project_id: PROJECT, action: "recolored", phase_id: PHASE });

    emit.mockReset();
    query.mockReset().mockReturnValue(ok([]));
    await TaskPhasesController.updateColor(req({ body: { color_code: "#112233" } }), createMockResponse());
    expect(emit).not.toHaveBeenCalled();
  });

  it("reorder: one 'reordered' event, even though the audit log runs after it", async () => {
    query.mockReturnValue(ok([{ handle_phase_sort_order: null }]));
    await TaskPhasesController.updateSortOrder(
      createMockRequest({ body: { project_id: PROJECT, phases: [{ id: "a", name: "A", sort_index: 1 }, { id: "b", name: "B", sort_index: 2 }] } }),
      createMockResponse()
    );
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][2]).toEqual({ project_id: PROJECT, action: "reordered" });
  });

  it("delete: one 'deleted' event; nothing if the phase was not there", async () => {
    query.mockReturnValue(ok([{ id: PHASE }]));
    await TaskPhasesController.deleteById(req(), createMockResponse());
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][2]).toEqual({ project_id: PROJECT, action: "deleted", phase_id: PHASE });

    emit.mockReset();
    query.mockReset().mockReturnValue(ok([]));
    await TaskPhasesController.deleteById(req(), createMockResponse());
    expect(emit).not.toHaveBeenCalled();
  });

  it("sends nothing before the write has finished, and nothing if the write fails (rolled back)", async () => {
    let finish: (value: unknown) => void = () => undefined;
    query.mockReturnValue(new Promise(resolve => (finish = resolve)));
    const pending = TaskPhasesController.deleteById(req(), createMockResponse());
    await Promise.resolve();
    expect(emit).not.toHaveBeenCalled(); // still in flight
    finish({ rows: [{ id: PHASE }] });
    await pending;
    expect(emit).toHaveBeenCalledTimes(1);

    emit.mockReset();
    query.mockReset().mockRejectedValue(new Error("deadlock detected"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const trace = jest.spyOn(console, "trace").mockImplementation(() => undefined);
    await TaskPhasesController.updateColor(req({ body: { color_code: "#112233" } }), createMockResponse());
    spy.mockRestore();
    trace.mockRestore();
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("gantt controller (Roadmap)", () => {
  const body = (extra: Record<string, unknown>) =>
    createMockRequest({ body: { project_id: PROJECT, phase_id: PHASE, ...extra } });

  it("createPhase: one 'created' event", async () => {
    query
      .mockReturnValueOnce(ok([{ next_sort_index: 2 }]))
      .mockReturnValueOnce(ok([{ id: PHASE, name: "P" }]));
    await GanttController.createPhase(body({ name: "P" }), createMockResponse());
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][2]).toEqual({ project_id: PROJECT, action: "created", phase_id: PHASE });
  });

  it("updatePhase: name only is 'renamed', colour only is 'recolored'", async () => {
    query.mockReturnValue(ok([{ id: PHASE }]));
    await GanttController.updatePhase(body({ name: "New name" }), createMockResponse());
    expect(emit.mock.calls[0][2].action).toBe("renamed");
    emit.mockReset();
    await GanttController.updatePhase(body({ color_code: "#123456" }), createMockResponse());
    expect(emit.mock.calls[0][2].action).toBe("recolored");
  });

  it("updatePhase: name + colour + dates in one request is still ONE event", async () => {
    query.mockReturnValue(ok([{ id: PHASE }]));
    await GanttController.updatePhase(
      body({ name: "N", color_code: "#123456", start_date: "2026-01-01", end_date: "2026-02-01" }),
      createMockResponse()
    );
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][2].action).toBe("updated");
  });

  it("updatePhase: unknown phase (404) sends nothing", async () => {
    query.mockReturnValue(ok([]));
    const res = createMockResponse();
    await GanttController.updatePhase(body({ name: "x" }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(emit).not.toHaveBeenCalled();
  });

  it("reorderPhases: several UPDATEs, but one 'reordered' event after the last", async () => {
    query.mockReturnValue(ok([]));
    await GanttController.reorderPhases(
      createMockRequest({ body: { project_id: PROJECT, phase_orders: [{ phase_id: "a", sort_index: 1 }, { phase_id: "b", sort_index: 2 }, { phase_id: "c", sort_index: 3 }] } }),
      createMockResponse()
    );
    expect(query).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][2]).toEqual({ project_id: PROJECT, action: "reordered" });
  });

  it("reorderPhases: a failure part-way sends nothing", async () => {
    query.mockReturnValueOnce(ok([])).mockRejectedValueOnce(new Error("boom"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const res = createMockResponse();
    await GanttController.reorderPhases(
      createMockRequest({ body: { project_id: PROJECT, phase_orders: [{ phase_id: "a", sort_index: 1 }, { phase_id: "b", sort_index: 2 }] } }),
      res
    );
    spy.mockRestore();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("one event per write", () => {
  it("neither phase controller calls into the other, so a write cannot emit twice", () => {
    const read = (file: string) => fs.readFileSync(path.join(__dirname, "..", "controllers", file), "utf8");
    expect(read("gantt-controller.ts")).not.toMatch(/task-phases-controller/);
    expect(read("task-phases-controller.ts")).not.toMatch(/gantt-controller/);
  });

  it("a single write on either path calls the emitter exactly once", async () => {
    query.mockReturnValue(ok([{ id: PHASE }]));
    await TaskPhasesController.updateColor(
      createMockRequest({ query: { id: PROJECT }, params: { id: PHASE }, body: { color_code: "#112233" } }),
      createMockResponse()
    );
    await GanttController.updatePhase(
      createMockRequest({ body: { project_id: PROJECT, phase_id: PHASE, color_code: "#112233" } }),
      createMockResponse()
    );
    expect(emit).toHaveBeenCalledTimes(2); // two writes, two events: one each
  });
});

describe("socket event enums", () => {
  it("the frontend list ends with the same names in the same order as the backend", () => {
    const names = (file: string) => {
      const text = fs.readFileSync(file, "utf8");
      const body = text.slice(text.indexOf("{", text.indexOf("enum SocketEvents")) + 1, text.lastIndexOf("}"));
      return body
        .split(/\r?\n/)
        .map(line => line.replace(/\/\/.*$/, "").trim())
        .filter(Boolean)
        .join(" ")
        .split(",")
        .map(item => item.trim().split("=")[0].trim())
        .filter(Boolean);
    };
    const backend = names(path.join(__dirname, "..", "socket.io", "events.ts"));
    const frontend = names(path.join(__dirname, "..", "..", "..", "worklenz-frontend", "src", "shared", "socket-events.ts"));
    // Socket.IO event names are the numeric enum values, so position matters.
    expect(backend.indexOf("PROJECT_PHASES_UPDATED")).toBeGreaterThan(-1);
    expect(frontend.indexOf("PROJECT_PHASES_UPDATED")).toBe(backend.indexOf("PROJECT_PHASES_UPDATED"));
    expect(frontend.slice(-4)).toEqual(backend.slice(-4));
  });
});
