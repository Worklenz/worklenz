// Backend coverage for Roadmap layouts (P1) and Roadmap tabs / saved views (P2), #2610.
//
// The permission, plan-gate, limit and undo tests drive the REAL routers and middleware over HTTP
// (verifyProjectAccess, verifyNonGuestProjectAccess, requireFeature, the controllers) against a
// stateful in-memory database (utils/roadmap-fake-db.ts). Nothing in the permission path is stubbed,
// so a rule that only exists in the UI, or only in a controller function that the router never
// reaches, fails these tests.
import express from "express";
import { AddressInfo } from "net";
import { request } from "http";
import { Server } from "http";

jest.unmock("../shared/project-saved-views");

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/paddle-utils", () => ({ __esModule: true, checkTeamSubscriptionStatus: jest.fn() }));
jest.mock("../shared/io", () => ({
  IO: { emitToProjectRoom: jest.fn(), getSocketById: jest.fn(), emit: jest.fn() },
}));
// Project role grants come from permission schemes (separate feature); here every grant is given
// so the only thing deciding access is the team role / project access level under test.
jest.mock("../shared/project-role-permissions", () => ({
  checkProjectRolePermission: async () => ({ allowed: true, roleName: null }),
  getProjectRolePermissions: async (_userId: string, _projectId: string, permissions: string[]) => permissions,
}));

import db from "../config/db";
import { IO } from "../shared/io";
import { SocketEvents } from "../socket.io/events";
import projectSavedViewsApiRouter from "../routes/apis/project-saved-views-api-router";
import projectRoadmapLayoutApiRouter from "../routes/apis/project-roadmap-layout-api-router";
import { canUseFeatureInProject, upgradeMessage } from "../shared/entitlements/gates";
import { checkTeamSubscriptionStatus } from "../shared/paddle-utils";
import {
  ROADMAP_SAVED_VIEWS_PER_PROJECT_LIMIT,
  SAVED_VIEW_CONFIG_VERSION,
  SAVED_VIEWS_PER_PROJECT_LIMIT,
  validateRoadmapSavedViewConfig,
  validateSavedViewBaseView,
  validateSavedViewConfig,
  validateSavedViewConfigForBaseView,
} from "../shared/project-saved-views";
import {
  deletePersonalRoadmapViews,
  deletePersonalRoadmapViewsInTeam,
} from "../shared/roadmap-layouts";
import { FakeRoadmapDb } from "./utils/roadmap-fake-db";

const PROJECT_ID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_PROJECT_ID = "660e8400-e29b-41d4-a716-446655440001";
const TEAM_ID = "team-1";
const PLAN_REQUIRED = "This feature requires a Business plan";

const emitMock = IO.emitToProjectRoom as unknown as jest.Mock;
const mockedDb = db as unknown as { query: jest.Mock; connect: jest.Mock; pool: { connect: jest.Mock } };

let fake: FakeRoadmapDb;

// ---- people -------------------------------------------------------------------------------------
const OWNER = "u-owner";
const ADMIN = "u-admin";
const PM = "u-pm"; // team Member + PROJECT_MANAGER on this project
const PM2 = "u-pm2";
const LEAD = "u-lead"; // team lead without project-manager access
const MEMBER = "u-member";
const MEMBER2 = "u-member2";
const GUEST = "u-guest"; // team guest (team_members.is_guest)
const PROJECT_GUEST = "u-project-guest"; // Member role with GUEST project access
const OUTSIDER = "u-outsider"; // active team member, not on the project

const seedPeople = () => {
  fake.addUser({ id: OWNER, name: "Olive Owner", role: "Owner", projectAccess: null });
  fake.addUser({ id: ADMIN, name: "Adam Admin", role: "Admin", projectAccess: null });
  fake.addUser({ id: PM, name: "Pia Manager", role: "Member", projectAccess: "PROJECT_MANAGER" });
  fake.addUser({ id: PM2, name: "Paul Manager", role: "Member", projectAccess: "PROJECT_MANAGER" });
  fake.addUser({ id: LEAD, name: "Lena Lead", role: "Team Lead", projectAccess: "MEMBER" });
  fake.addUser({ id: MEMBER, name: "Mia Member", role: "Member", projectAccess: "MEMBER" });
  fake.addUser({ id: MEMBER2, name: "Max Member", role: "Member", projectAccess: "MEMBER" });
  fake.addUser({ id: GUEST, name: "Gus Guest", role: "Member", isGuest: true, projectAccess: "GUEST" });
  fake.addUser({ id: PROJECT_GUEST, name: "Gia Guest", role: "Member", projectAccess: "GUEST" });
  fake.addUser({ id: OUTSIDER, name: "Otto Outsider", role: "Member", projectAccess: null });
};

// ---- HTTP harness -------------------------------------------------------------------------------
let server: Server;
let port: number;
let previousMode: string | undefined;

interface Reply {
  status: number;
  body: any;
}

const send = (
  method: string,
  path: string,
  as: string,
  body?: unknown,
  plan = "Business"
): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        headers: {
          "x-user": as,
          "x-plan": plan,
          ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
        },
      },
      res => {
        let raw = "";
        res.on("data", chunk => (raw += chunk));
        res.on("end", () => {
          let parsed: any = raw;
          try {
            parsed = raw ? JSON.parse(raw) : undefined;
          } catch {
            /* keep raw */
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });

const VIEWS = `/projects/${PROJECT_ID}/saved-views`;
const LAYOUT = `/projects/${PROJECT_ID}/roadmap-layout`;

const roadmapBody = (name: string, taskColor = "status", extra: Record<string, unknown> = {}) => ({
  name,
  base_view: "roadmap",
  config: { version: SAVED_VIEW_CONFIG_VERSION, task_color: taskColor },
  ...extra,
});
const config = (taskColor: string) => ({ version: SAVED_VIEW_CONFIG_VERSION, task_color: taskColor });

beforeAll(async () => {
  previousMode = process.env.WORKLENZ_DEPLOYMENT_MODE;
  process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.header("x-user") as string;
    const person = fake.users.get(id);
    Object.assign(req, {
      user: {
        id,
        team_id: TEAM_ID,
        name: person?.name,
        owner: person?.role === "Owner",
        is_admin: person?.role === "Admin",
        role_name: person?.role,
        is_guest: !!person?.isGuest,
        subscription_type: "PADDLE",
        plan_name: req.header("x-plan"),
      },
    });
    next();
  });
  app.use("/projects/:projectId/saved-views", projectSavedViewsApiRouter);
  app.use("/projects/:projectId/roadmap-layout", projectRoadmapLayoutApiRouter);

  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (previousMode === undefined) delete process.env.WORKLENZ_DEPLOYMENT_MODE;
  else process.env.WORKLENZ_DEPLOYMENT_MODE = previousMode;
});

beforeEach(() => {
  fake = new FakeRoadmapDb(PROJECT_ID, TEAM_ID);
  seedPeople();
  mockedDb.query.mockImplementation(fake.query);
  mockedDb.connect.mockImplementation(fake.connect);
  mockedDb.pool.connect.mockImplementation(fake.connect);
  jest.spyOn(console, "error").mockImplementation(() => undefined); // [SECURITY] 403 logs
});

const emittedEvents = () => emitMock.mock.calls.map(([room, event, payload]) => ({ room, event, payload }));

// ================================================================================================
// Validator
// ================================================================================================
describe("saved view config validators", () => {
  const tasksListConfig = () => ({
    version: SAVED_VIEW_CONFIG_VERSION,
    priorities: ["550e8400-e29b-41d4-a716-446655440000"],
    statuses: [],
    search: "bug",
    archived: true,
    group: "phase",
    sort_field: "end_date",
    sort_order: "DESC",
  });

  describe("roadmap config", () => {
    it.each(["default", "status", "priority", "none"])("accepts task_color %s", taskColor => {
      expect(validateRoadmapSavedViewConfig(config(taskColor))).toEqual({
        ok: true,
        value: config(taskColor),
      });
    });

    it("drops nothing and adds nothing: the stored value is exactly version + task_color", () => {
      const result = validateRoadmapSavedViewConfig(config("priority"));
      expect(result.ok && Object.keys(result.value).sort()).toEqual(["task_color", "version"]);
    });

    it.each([
      ["missing task_color", { version: 1 }],
      ["null task_color", { version: 1, task_color: null }],
      ["empty task_color", { version: 1, task_color: "" }],
      ["wrong-case task_color", { version: 1, task_color: "Status" }],
      ["unknown colour", { version: 1, task_color: "red" }],
      ["numeric task_color", { version: 1, task_color: 2 }],
      ["array task_color", { version: 1, task_color: ["status"] }],
      ["missing version", { task_color: "status" }],
      ["wrong version", { version: 2, task_color: "status" }],
      ["string version", { version: "1", task_color: "status" }],
      ["group key", { version: 1, task_color: "status", group: "phase" }],
      ["zoom key", { version: 1, task_color: "status", zoom: 2 }],
      ["tasks-list filter key", { version: 1, task_color: "status", statuses: [] }],
      ["prototype-style key", JSON.parse('{"version":1,"task_color":"status","__proto__x":1}')],
    ])("rejects %s", (_label, raw) => {
      expect(validateRoadmapSavedViewConfig(raw).ok).toBe(false);
    });

    it.each([undefined, null, "default", 1, true, []])("rejects non-object config %p", raw => {
      expect(validateRoadmapSavedViewConfig(raw).ok).toBe(false);
    });
  });

  describe("tasks-list config is still validated as before", () => {
    it("accepts the full config and a version-only config (defaults filled in)", () => {
      expect(validateSavedViewConfig(tasksListConfig()).ok).toBe(true);
      const minimal = validateSavedViewConfig({ version: SAVED_VIEW_CONFIG_VERSION });
      expect(minimal).toEqual({
        ok: true,
        value: {
          version: SAVED_VIEW_CONFIG_VERSION,
          priorities: [],
          statuses: [],
          phases: [],
          members: [],
          labels: [],
          search: "",
          archived: false,
          group: "status",
          sort_field: "",
          sort_order: "ASC",
        },
      });
    });

    it("de-duplicates ids", () => {
      const id = "550e8400-e29b-41d4-a716-446655440000";
      const result = validateSavedViewConfig({ version: 1, statuses: [id, id] });
      expect(result.ok && result.value.statuses).toEqual([id]);
    });

    it.each([
      ["task_color is not a tasks-list key", { version: 1, task_color: "status" }],
      ["unknown key", { version: 1, nope: true }],
      ["non-UUID id", { version: 1, statuses: ["not-a-uuid"] }],
      ["non-array id list", { version: 1, statuses: "x" }],
      ["bad group", { version: 1, group: "roadmap" }],
      ["bad sort order", { version: 1, sort_order: "UP" }],
      ["bad sort field", { version: 1, sort_field: "Bad Field!" }],
      ["non-boolean archived", { version: 1, archived: "yes" }],
      ["oversized search", { version: 1, search: "x".repeat(201) }],
      ["too many ids", { version: 1, labels: Array.from({ length: 201 }, (_, i) => `550e8400-e29b-41d4-a716-${String(i).padStart(12, "0")}`) }],
      ["wrong version", { version: 9 }],
    ])("rejects %s", (_label, raw) => {
      expect(validateSavedViewConfig(raw).ok).toBe(false);
    });

    it("is chosen by base view and the two shapes do not cross over", () => {
      expect(validateSavedViewConfigForBaseView("tasks-list", tasksListConfig()).ok).toBe(true);
      expect(validateSavedViewConfigForBaseView("tasks-list", config("status")).ok).toBe(false);
      expect(validateSavedViewConfigForBaseView("roadmap", config("status")).ok).toBe(true);
      expect(validateSavedViewConfigForBaseView("roadmap", tasksListConfig()).ok).toBe(false);
    });

    it("defaults base_view to tasks-list and rejects unknown ones", () => {
      expect(validateSavedViewBaseView(undefined)).toEqual({ ok: true, value: "tasks-list" });
      expect(validateSavedViewBaseView("roadmap")).toEqual({ ok: true, value: "roadmap" });
      expect(validateSavedViewBaseView("board").ok).toBe(false);
    });
  });

  describe("through the API (server-side, not only the pure functions)", () => {
    it("rejects an invalid roadmap config with 400 and stores nothing", async () => {
      for (const bad of [{ version: 1 }, { version: 1, task_color: "red" }, { version: 1, task_color: "status", group: "phase" }]) {
        const res = await send("POST", VIEWS, PM, { name: "Bad", base_view: "roadmap", config: bad });
        expect(res.status).toBe(400);
      }
      expect(fake.views).toHaveLength(0);
    });

    it("rejects a tasks-list config on a roadmap view and a roadmap config on a tasks-list view", async () => {
      const a = await send("POST", VIEWS, PM, { name: "A", base_view: "roadmap", config: { version: 1 } });
      const b = await send("POST", VIEWS, PM, { name: "B", base_view: "tasks-list", config: config("status") });
      expect([a.status, b.status]).toEqual([400, 400]);
      expect(fake.views).toHaveLength(0);
    });

    it("validates an update against the stored view's own type, not what the client claims", async () => {
      const view = fake.seedView({ name: "Mine", created_by: PM });
      const res = await send("PUT", `${VIEWS}/${view.id}`, PM, { base_view: "tasks-list", config: { version: 1, statuses: [] } });
      expect(res.status).toBe(400);
      expect(view.config).toEqual(config("default"));
    });

    it("still creates a valid tasks-list view exactly as before", async () => {
      const res = await send("POST", VIEWS, MEMBER, { name: "List", config: { version: 1 } });
      expect(res.status).toBe(200);
      expect(res.body.body).toMatchObject({ base_view: "tasks-list", visibility: "shared", can_undo: false });
    });

    it("keeps tasks-list views shared-only", async () => {
      const res = await send("POST", VIEWS, MEMBER, { name: "List", config: { version: 1 }, visibility: "personal" });
      expect(res.status).toBe(400);
    });

    it("rejects an unknown visibility value", async () => {
      const res = await send("POST", VIEWS, PM, roadmapBody("X", "status", { visibility: "private" }));
      expect(res.status).toBe(400);
    });
  });
});

// ================================================================================================
// Built-in Roadmap layout
// ================================================================================================
describe("built-in Roadmap layout (/roadmap-layout)", () => {
  it("returns the default when the project has no saved row", async () => {
    const res = await send("GET", LAYOUT, MEMBER);
    expect(res.status).toBe(200);
    expect(res.body.body).toEqual({ task_color: "default", can_undo: false });
    expect(fake.layouts.size).toBe(0); // reading never creates a row
  });

  it("saves a colour rule and reports that it can be undone", async () => {
    const save = await send("PUT", LAYOUT, PM, { task_color: "priority" });
    expect(save.status).toBe(200);
    expect(save.body.body).toEqual({ task_color: "priority", can_undo: true });

    const read = await send("GET", LAYOUT, MEMBER);
    expect(read.body.body).toEqual({ task_color: "priority", can_undo: true });
  });

  it.each([undefined, null, "", "Status", "red", 1, ["status"]])("rejects task_color %p with 400", async taskColor => {
    const res = await send("PUT", LAYOUT, PM, { task_color: taskColor });
    expect(res.status).toBe(400);
    expect(fake.layouts.size).toBe(0);
  });

  it("undo restores the previous value once; a second undo is 409", async () => {
    await send("PUT", LAYOUT, PM, { task_color: "status" });

    const first = await send("POST", `${LAYOUT}/undo`, PM);
    expect(first.status).toBe(200);
    expect(first.body.body).toEqual({ task_color: "default", can_undo: false });
    expect((await send("GET", LAYOUT, PM)).body.body).toEqual({ task_color: "default", can_undo: false });

    const second = await send("POST", `${LAYOUT}/undo`, PM);
    expect(second.status).toBe(409);
    expect(second.body.done).toBe(false);
    expect((await send("GET", LAYOUT, PM)).body.body.task_color).toBe("default");
  });

  it("undo with no row at all is 409", async () => {
    expect((await send("POST", `${LAYOUT}/undo`, PM)).status).toBe(409);
  });

  it("keeps only the value that was just replaced (one level of undo)", async () => {
    await send("PUT", LAYOUT, PM, { task_color: "status" });
    await send("PUT", LAYOUT, PM, { task_color: "priority" });
    await send("PUT", LAYOUT, PM, { task_color: "none" });

    const undo = await send("POST", `${LAYOUT}/undo`, PM);
    expect(undo.body.body.task_color).toBe("priority"); // not "default", not "status"
    expect((await send("POST", `${LAYOUT}/undo`, PM)).status).toBe(409);
  });

  it("scopes the previous value to its own project", async () => {
    fake.layouts.set(OTHER_PROJECT_ID, { task_color: "none", previous_task_color: "status", updated_by: OWNER });

    await send("PUT", LAYOUT, PM, { task_color: "priority" });
    await send("PUT", LAYOUT, PM, { task_color: "status" });
    await send("POST", `${LAYOUT}/undo`, PM);

    expect(fake.layouts.get(PROJECT_ID)).toMatchObject({ task_color: "priority", previous_task_color: null });
    expect(fake.layouts.get(OTHER_PROJECT_ID)).toEqual({ task_color: "none", previous_task_color: "status", updated_by: OWNER });
  });

  it("first save records the implicit default as the thing to undo to", async () => {
    await send("PUT", LAYOUT, PM, { task_color: "none" });
    expect(fake.layouts.get(PROJECT_ID)).toMatchObject({ task_color: "none", previous_task_color: "default" });
  });

  describe("who may change it (enforced by the API)", () => {
    it.each([
      ["team owner", OWNER],
      ["team admin", ADMIN],
      ["project manager", PM],
    ])("%s can save and undo", async (_label, user) => {
      expect((await send("PUT", LAYOUT, user, { task_color: "status" })).status).toBe(200);
      expect((await send("POST", `${LAYOUT}/undo`, user)).status).toBe(200);
    });

    it.each([
      ["plain member", MEMBER],
      ["team lead without PM access", LEAD],
    ])("%s gets 403 on save and undo and nothing changes", async (_label, user) => {
      fake.layouts.set(PROJECT_ID, { task_color: "none", previous_task_color: "status", updated_by: PM });
      const save = await send("PUT", LAYOUT, user, { task_color: "priority" });
      const undo = await send("POST", `${LAYOUT}/undo`, user);
      expect([save.status, undo.status]).toEqual([403, 403]);
      expect(fake.layouts.get(PROJECT_ID)).toEqual({ task_color: "none", previous_task_color: "status", updated_by: PM });
    });

    it.each([
      ["team guest", GUEST],
      ["project guest", PROJECT_GUEST],
    ])("%s gets 403 on save and undo", async (_label, user) => {
      const save = await send("PUT", LAYOUT, user, { task_color: "priority" });
      const undo = await send("POST", `${LAYOUT}/undo`, user);
      expect([save.status, undo.status]).toEqual([403, 403]);
      expect(fake.layouts.size).toBe(0);
    });

    it("a project member of any kind (even a guest) can still read the layout", async () => {
      for (const user of [MEMBER, GUEST, PROJECT_GUEST]) {
        expect((await send("GET", LAYOUT, user)).status).toBe(200);
      }
    });

    it("someone who is not on the project cannot read or change it", async () => {
      const get = await send("GET", LAYOUT, OUTSIDER);
      const put = await send("PUT", LAYOUT, OUTSIDER, { task_color: "status" });
      expect([get.status, put.status]).toEqual([403, 403]);
      expect(fake.layouts.size).toBe(0);
    });
  });

  describe("plan gate", () => {
    it.each([
      ["GET", LAYOUT, undefined],
      ["PUT", LAYOUT, { task_color: "status" }],
      ["POST", `${LAYOUT}/undo`, undefined],
    ])("%s is refused with the plan-required response on a non-Business team", async (method, path, body) => {
      fake.layouts.set(PROJECT_ID, { task_color: "none", previous_task_color: "status", updated_by: PM });
      const res = await send(method, path, OWNER, body, "Pro");
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(PLAN_REQUIRED);
      expect(res.body.message).toBe(upgradeMessage("roadmap_layout"));
      expect(fake.layouts.get(PROJECT_ID)).toEqual({ task_color: "none", previous_task_color: "status", updated_by: PM });
      expect(emitMock).not.toHaveBeenCalled();
    });
  });

  describe("socket event", () => {
    it("is emitted to the project room on save and on undo", async () => {
      await send("PUT", LAYOUT, PM, { task_color: "status" });
      await send("POST", `${LAYOUT}/undo`, PM);

      expect(emittedEvents()).toEqual([
        { room: PROJECT_ID, event: SocketEvents.ROADMAP_LAYOUT_CHANGED, payload: { project_id: PROJECT_ID, kind: "layout", action: "saved" } },
        { room: PROJECT_ID, event: SocketEvents.ROADMAP_LAYOUT_CHANGED, payload: { project_id: PROJECT_ID, kind: "layout", action: "undone" } },
      ]);
    });

    it("is not emitted when the request is refused or changes nothing", async () => {
      await send("PUT", LAYOUT, MEMBER, { task_color: "status" }); // 403
      await send("PUT", LAYOUT, PM, { task_color: "red" }); // 400
      await send("POST", `${LAYOUT}/undo`, PM); // 409: nothing to undo
      await send("GET", LAYOUT, PM);
      expect(emitMock).not.toHaveBeenCalled();
    });
  });
});

// ================================================================================================
// Roadmap views (tabs)
// ================================================================================================
describe("Roadmap views (/saved-views, base_view=roadmap)", () => {
  describe("creating", () => {
    it.each([
      ["project manager", PM],
      ["team owner", OWNER],
      ["team admin", ADMIN],
    ])("a %s can create a shared view", async (_label, user) => {
      const res = await send("POST", VIEWS, user, roadmapBody("Shared tab", "priority", { visibility: "shared" }));
      expect(res.status).toBe(200);
      expect(res.body.body).toMatchObject({
        name: "Shared tab",
        base_view: "roadmap",
        visibility: "shared",
        created_by: user,
        config: config("priority"),
        can_undo: false,
      });
    });

    it("visibility defaults to shared, so a plain member cannot create one by omission either", async () => {
      const res = await send("POST", VIEWS, MEMBER, roadmapBody("No visibility given"));
      expect(res.status).toBe(403);
      expect(fake.views).toHaveLength(0);
    });

    it("a member can create a personal view", async () => {
      const res = await send("POST", VIEWS, MEMBER, roadmapBody("Mine", "none", { visibility: "personal" }));
      expect(res.status).toBe(200);
      expect(res.body.body).toMatchObject({ visibility: "personal", created_by: MEMBER, base_view: "roadmap" });
    });

    it.each([
      ["plain member", MEMBER],
      ["team lead without PM access", LEAD],
    ])("a %s cannot create a shared view (403, nothing stored)", async (_label, user) => {
      const res = await send("POST", VIEWS, user, roadmapBody("Nope", "status", { visibility: "shared" }));
      expect(res.status).toBe(403);
      expect(fake.views).toHaveLength(0);
      expect(emitMock).not.toHaveBeenCalled();
    });

    it("a team guest gets 403 for shared and personal views", async () => {
      const shared = await send("POST", VIEWS, GUEST, roadmapBody("G1", "status", { visibility: "shared" }));
      const personal = await send("POST", VIEWS, GUEST, roadmapBody("G2", "status", { visibility: "personal" }));
      expect([shared.status, personal.status]).toEqual([403, 403]);
      expect(fake.views).toHaveLength(0);
    });

    it("a project-level guest (Member role, GUEST access) gets 403 even for a personal view", async () => {
      const res = await send("POST", VIEWS, PROJECT_GUEST, roadmapBody("G", "status", { visibility: "personal" }));
      expect(res.status).toBe(403);
      expect(fake.views).toHaveLength(0);
    });

    it("someone not on the project gets 403", async () => {
      const res = await send("POST", VIEWS, OUTSIDER, roadmapBody("X", "status", { visibility: "personal" }));
      expect(res.status).toBe(403);
      expect(fake.views).toHaveLength(0);
    });

    it("refuses a duplicate name among the tabs the caller can see, case-insensitively", async () => {
      fake.seedView({ name: "Plan", created_by: PM, visibility: "shared" });
      const res = await send("POST", VIEWS, MEMBER, roadmapBody("  plan ", "status", { visibility: "personal" }));
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/already exists/);
    });

    it("lets two people each keep a personal view with the same name", async () => {
      fake.seedView({ name: "Mine", created_by: MEMBER2, visibility: "personal" });
      const res = await send("POST", VIEWS, MEMBER, roadmapBody("Mine", "status", { visibility: "personal" }));
      expect(res.status).toBe(200);
    });
  });

  describe("visibility of personal views", () => {
    let personal: ReturnType<FakeRoadmapDb["seedView"]>;
    let shared: ReturnType<FakeRoadmapDb["seedView"]>;

    beforeEach(() => {
      shared = fake.seedView({ name: "Team tab", created_by: PM, visibility: "shared" });
      personal = fake.seedView({ name: "Private tab", created_by: MEMBER, visibility: "personal" });
    });

    const namesFor = async (user: string) =>
      (await send("GET", VIEWS, user)).body.body.map((v: { name: string }) => v.name);

    it("the creator sees their personal view and the shared one", async () => {
      expect(await namesFor(MEMBER)).toEqual(["Team tab", "Private tab"]);
    });

    it.each([
      ["another member", MEMBER2],
      ["the project manager", PM],
      ["the team owner", OWNER],
      ["a team admin", ADMIN],
      ["a guest", GUEST],
    ])("%s does not see it", async (_label, user) => {
      expect(await namesFor(user)).toEqual(["Team tab"]);
    });

    it.each([
      ["rename", "PUT", { name: "Hijacked" }],
      ["config change", "PUT", { config: config("none") }],
      ["undo", "POST", undefined],
      ["delete", "DELETE", undefined],
    ])("%s of someone else's personal view is 404 even for an owner, and changes nothing", async (_label, method, body) => {
      personal.previous_config = config("status");
      const path = method === "POST" ? `${VIEWS}/${personal.id}/undo` : `${VIEWS}/${personal.id}`;
      for (const user of [OWNER, ADMIN, PM, MEMBER2]) {
        const res = await send(method, path, user, body);
        expect(res.status).toBe(404);
      }
      expect(personal).toMatchObject({ name: "Private tab", config: config("default"), previous_config: config("status") });
      expect(fake.views).toContain(personal);
      expect(shared.name).toBe("Team tab");
    });
  });

  describe("rename and delete rules", () => {
    it("the creator of a personal view can rename and delete it", async () => {
      const view = fake.seedView({ name: "Mine", created_by: MEMBER, visibility: "personal" });
      const rename = await send("PUT", `${VIEWS}/${view.id}`, MEMBER, { name: "Renamed" });
      expect(rename.status).toBe(200);
      expect(rename.body.body.name).toBe("Renamed");
      expect((await send("DELETE", `${VIEWS}/${view.id}`, MEMBER)).status).toBe(200);
      expect(fake.views).toHaveLength(0);
    });

    describe("shared view", () => {
      let view: ReturnType<FakeRoadmapDb["seedView"]>;
      beforeEach(() => {
        view = fake.seedView({ name: "Shared", created_by: PM, visibility: "shared" });
      });

      it.each([
        ["its creator (project manager)", PM],
        ["another project manager", PM2],
        ["the team owner", OWNER],
        ["a team admin", ADMIN],
      ])("%s can rename it", async (_label, user) => {
        const res = await send("PUT", `${VIEWS}/${view.id}`, user, { name: `By ${user}` });
        expect(res.status).toBe(200);
        expect(view.name).toBe(`By ${user}`);
      });

      it.each([
        ["another project manager", PM2],
        ["the team owner", OWNER],
        ["a team admin", ADMIN],
        ["its creator (project manager)", PM],
      ])("%s can delete it", async (_label, user) => {
        expect((await send("DELETE", `${VIEWS}/${view.id}`, user)).status).toBe(200);
        expect(fake.views).toHaveLength(0);
      });

      it.each([
        ["another member", MEMBER],
        ["a team lead without PM access", LEAD],
      ])("%s cannot rename, change, undo or delete it", async (_label, user) => {
        view.previous_config = config("status");
        const results = [
          await send("PUT", `${VIEWS}/${view.id}`, user, { name: "Nope" }),
          await send("PUT", `${VIEWS}/${view.id}`, user, { config: config("none") }),
          await send("POST", `${VIEWS}/${view.id}/undo`, user),
          await send("DELETE", `${VIEWS}/${view.id}`, user),
        ];
        expect(results.map(r => r.status)).toEqual([403, 403, 403, 403]);
        expect(view).toMatchObject({ name: "Shared", config: config("default"), previous_config: config("status") });
        expect(fake.views).toContain(view);
      });

      it("a project manager who created a view is still bound by the role rule: demoted to member, they lose access", async () => {
        fake.users.get(PM)!.projectAccess = "MEMBER";
        expect((await send("PUT", `${VIEWS}/${view.id}`, PM, { name: "Still mine?" })).status).toBe(403);
        expect((await send("DELETE", `${VIEWS}/${view.id}`, PM)).status).toBe(403);
        expect(fake.views).toContain(view);
      });
    });

    describe("guests", () => {
      it.each([
        ["team guest", GUEST],
        ["project guest", PROJECT_GUEST],
      ])("a %s gets 403 renaming, undoing or deleting a shared view", async (_label, user) => {
        const view = fake.seedView({ name: "Shared", created_by: PM, visibility: "shared", previous_config: config("status") });
        const results = [
          await send("PUT", `${VIEWS}/${view.id}`, user, { name: "Nope" }),
          await send("POST", `${VIEWS}/${view.id}/undo`, user),
          await send("DELETE", `${VIEWS}/${view.id}`, user),
        ];
        expect(results.map(r => r.status)).toEqual([403, 403, 403]);
        expect(fake.views).toContain(view);
        expect(view.name).toBe("Shared");
      });

      it("a guest cannot keep using a personal view made before they became a guest", async () => {
        const view = fake.seedView({ name: "Old", created_by: PROJECT_GUEST, visibility: "personal", previous_config: config("status") });
        const results = [
          await send("PUT", `${VIEWS}/${view.id}`, PROJECT_GUEST, { name: "New" }),
          await send("POST", `${VIEWS}/${view.id}/undo`, PROJECT_GUEST),
        ];
        expect(results.map(r => r.status)).toEqual([403, 403]);
        expect(view).toMatchObject({ name: "Old", previous_config: config("status") });
      });

      it("a guest can still list the shared tabs (read-only)", async () => {
        fake.seedView({ name: "Shared", created_by: PM, visibility: "shared" });
        const res = await send("GET", VIEWS, GUEST);
        expect(res.status).toBe(200);
        expect(res.body.body.map((v: { name: string }) => v.name)).toEqual(["Shared"]);
      });
    });

    it("returns 404 for an unknown or malformed view id and for a view of another project", async () => {
      expect((await send("PUT", `${VIEWS}/not-a-uuid`, PM, { name: "x" })).status).toBe(404);
      expect((await send("DELETE", `${VIEWS}/550e8400-e29b-41d4-a716-446655440999`, PM)).status).toBe(404);
      const foreign = fake.seedView({ name: "Foreign", created_by: PM, project_id: OTHER_PROJECT_ID });
      expect((await send("DELETE", `${VIEWS}/${foreign.id}`, PM)).status).toBe(404);
      expect(fake.views).toContain(foreign);
    });

    it("refuses to rename onto an existing visible name", async () => {
      fake.seedView({ name: "Taken", created_by: PM, visibility: "shared" });
      const view = fake.seedView({ name: "Other", created_by: PM, visibility: "shared" });
      const res = await send("PUT", `${VIEWS}/${view.id}`, PM, { name: "taken" });
      expect(res.status).toBe(400);
      expect(view.name).toBe("Other");
    });

    it("allows renaming a view to a case variant of its own name", async () => {
      const view = fake.seedView({ name: "Plan", created_by: PM, visibility: "shared" });
      expect((await send("PUT", `${VIEWS}/${view.id}`, PM, { name: "PLAN" })).status).toBe(200);
    });
  });

  describe("limit of Roadmap tabs per project", () => {
    it("refuses a 4th Roadmap view", async () => {
      expect(ROADMAP_SAVED_VIEWS_PER_PROJECT_LIMIT).toBe(3);
      for (const name of ["One", "Two", "Three"]) {
        expect((await send("POST", VIEWS, PM, roadmapBody(name))).status).toBe(200);
      }
      const fourth = await send("POST", VIEWS, PM, roadmapBody("Four"));
      expect(fourth.status).toBe(400);
      expect(fourth.body.message).toContain("3 Roadmap tabs");
      expect(fake.roadmapViews()).toHaveLength(3);
    });

    it("counts shared and everyone's personal views together", async () => {
      fake.seedView({ name: "S", created_by: PM, visibility: "shared" });
      fake.seedView({ name: "P1", created_by: MEMBER2, visibility: "personal" });
      fake.seedView({ name: "P2", created_by: OWNER, visibility: "personal" });
      // A personal view the caller cannot even see still uses up a slot.
      const res = await send("POST", VIEWS, MEMBER, roadmapBody("Mine", "status", { visibility: "personal" }));
      expect(res.status).toBe(400);
      expect(fake.roadmapViews()).toHaveLength(3);
    });

    it("frees a slot when a view is deleted", async () => {
      const views = ["A", "B", "C"].map(name => fake.seedView({ name, created_by: PM }));
      expect((await send("POST", VIEWS, PM, roadmapBody("D"))).status).toBe(400);
      expect((await send("DELETE", `${VIEWS}/${views[0].id}`, PM)).status).toBe(200);
      expect((await send("POST", VIEWS, PM, roadmapBody("D"))).status).toBe(200);
    });

    it("two concurrent creates at 2 existing views let only one succeed", async () => {
      fake.seedView({ name: "A", created_by: PM });
      fake.seedView({ name: "B", created_by: PM });

      const [first, second] = await Promise.all([
        send("POST", VIEWS, PM, roadmapBody("From PM", "status")),
        send("POST", VIEWS, MEMBER, roadmapBody("From member", "priority", { visibility: "personal" })),
      ]);

      expect([first.status, second.status].sort()).toEqual([200, 400]);
      expect(fake.roadmapViews()).toHaveLength(3);
    });

    it("many concurrent creates never exceed the limit and never reuse a sort_order", async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) => send("POST", VIEWS, PM, roadmapBody(`Tab ${i}`)))
      );
      expect(results.filter(r => r.status === 200)).toHaveLength(3);
      expect(results.filter(r => r.status === 400)).toHaveLength(5);
      const orders = fake.roadmapViews().map(v => v.sort_order);
      expect(new Set(orders).size).toBe(3);
    });

    describe("the List (tasks-list) limit is unaffected", () => {
      const seedLists = (count: number) =>
        Array.from({ length: count }, (_, i) =>
          fake.seedView({ name: `List ${i}`, created_by: MEMBER, base_view: "tasks-list", config: { version: 1 }, sort_order: i })
        );
      const createList = (name: string, user = MEMBER, plan = "Business") =>
        send("POST", VIEWS, user, { name, config: { version: 1 } }, plan);

      it("Roadmap tabs do not use up List slots", async () => {
        seedLists(SAVED_VIEWS_PER_PROJECT_LIMIT - 1);
        for (const name of ["R1", "R2", "R3"]) fake.seedView({ name, created_by: PM });

        expect((await createList("Last list")).status).toBe(200);
        const over = await createList("One too many");
        expect(over.status).toBe(400);
        expect(over.body.message).toContain(String(SAVED_VIEWS_PER_PROJECT_LIMIT));
      });

      it("a full List does not block Roadmap tabs", async () => {
        seedLists(SAVED_VIEWS_PER_PROJECT_LIMIT);
        expect((await send("POST", VIEWS, PM, roadmapBody("R1"))).status).toBe(200);
      });

      it("List views can still be created on a plan without Roadmap layouts", async () => {
        expect((await createList("On Pro", MEMBER, "Pro")).status).toBe(200);
      });
    });
  });

  describe("undo", () => {
    it("restores the previous config once; a second undo is 409", async () => {
      const created = await send("POST", VIEWS, PM, roadmapBody("Tab", "status"));
      const id = created.body.body.id;

      const edit = await send("PUT", `${VIEWS}/${id}`, PM, { config: config("priority") });
      expect(edit.body.body).toMatchObject({ config: config("priority"), can_undo: true });

      const undo = await send("POST", `${VIEWS}/${id}/undo`, PM);
      expect(undo.status).toBe(200);
      expect(undo.body.body).toMatchObject({ config: config("status"), can_undo: false });

      const again = await send("POST", `${VIEWS}/${id}/undo`, PM);
      expect(again.status).toBe(409);
      expect(fake.views[0].config).toEqual(config("status"));
    });

    it("keeps one level only: after A -> B -> C, undo gives B, then nothing", async () => {
      const view = fake.seedView({ name: "Tab", created_by: PM, config: config("status") });
      await send("PUT", `${VIEWS}/${view.id}`, PM, { config: config("priority") });
      await send("PUT", `${VIEWS}/${view.id}`, PM, { config: config("none") });

      expect((await send("POST", `${VIEWS}/${view.id}/undo`, PM)).body.body.config).toEqual(config("priority"));
      expect((await send("POST", `${VIEWS}/${view.id}/undo`, PM)).status).toBe(409);
    });

    it("a rename does not use up or overwrite the undo", async () => {
      const view = fake.seedView({ name: "Tab", created_by: PM, config: config("status") });
      await send("PUT", `${VIEWS}/${view.id}`, PM, { config: config("priority") });
      await send("PUT", `${VIEWS}/${view.id}`, PM, { name: "Renamed" });

      const undo = await send("POST", `${VIEWS}/${view.id}/undo`, PM);
      expect(undo.status).toBe(200);
      expect(undo.body.body).toMatchObject({ name: "Renamed", config: config("status") });
    });

    it("works on a personal view for its creator", async () => {
      const view = fake.seedView({ name: "Mine", created_by: MEMBER, visibility: "personal", config: config("status") });
      await send("PUT", `${VIEWS}/${view.id}`, MEMBER, { config: config("none") });
      const undo = await send("POST", `${VIEWS}/${view.id}/undo`, MEMBER);
      expect(undo.body.body.config).toEqual(config("status"));
    });

    it("is 409 for a view that was never edited", async () => {
      const view = fake.seedView({ name: "Fresh", created_by: PM });
      expect((await send("POST", `${VIEWS}/${view.id}/undo`, PM)).status).toBe(409);
    });

    it("is only for Roadmap tabs", async () => {
      const list = fake.seedView({ name: "List", created_by: PM, base_view: "tasks-list", config: { version: 1 } });
      expect((await send("POST", `${VIEWS}/${list.id}/undo`, PM)).status).toBe(400);
    });

    it("a tasks-list edit never records an undo step", async () => {
      const list = fake.seedView({ name: "List", created_by: PM, base_view: "tasks-list", config: { version: 1 } });
      const res = await send("PUT", `${VIEWS}/${list.id}`, MEMBER, { config: { version: 1, search: "x" } });
      expect(res.status).toBe(200);
      expect(list.previous_config).toBeNull();
      expect(res.body.body.can_undo).toBe(false);
    });
  });

  describe("plan gate", () => {
    let view: ReturnType<FakeRoadmapDb["seedView"]>;
    beforeEach(() => {
      view = fake.seedView({ name: "Shared", created_by: PM, visibility: "shared", previous_config: config("status") });
    });

    it.each([
      ["create (shared)", "POST", () => VIEWS, () => roadmapBody("New", "status", { visibility: "shared" })],
      ["create (personal)", "POST", () => VIEWS, () => roadmapBody("New", "status", { visibility: "personal" })],
      ["rename", "PUT", () => `${VIEWS}/${view.id}`, () => ({ name: "Renamed" })],
      ["config change", "PUT", () => `${VIEWS}/${view.id}`, () => ({ config: config("none") })],
      ["undo", "POST", () => `${VIEWS}/${view.id}/undo`, () => undefined],
      ["delete", "DELETE", () => `${VIEWS}/${view.id}`, () => undefined],
    ])("%s gets the plan-required response on a non-Business team, even for the owner", async (_label, method, path, body) => {
      const res = await send(method as string, (path as () => string)(), OWNER, (body as () => unknown)(), "Pro");
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(PLAN_REQUIRED);
      expect(res.body.message).toBe(upgradeMessage("roadmap_layout"));
      expect(fake.views).toEqual([view]);
      expect(view).toMatchObject({ name: "Shared", config: config("default"), previous_config: config("status") });
      expect(emitMock).not.toHaveBeenCalled();
    });

    it("hides Roadmap views from the list on a non-Business team but keeps List views", async () => {
      fake.seedView({ name: "List", created_by: PM, base_view: "tasks-list", config: { version: 1 } });
      const pro = await send("GET", VIEWS, OWNER, undefined, "Pro");
      expect(pro.body.body.map((v: { name: string }) => v.name)).toEqual(["List"]);
      const business = await send("GET", VIEWS, OWNER);
      expect(business.body.body.map((v: { name: string }) => v.name).sort()).toEqual(["List", "Shared"]);
    });
  });

  describe("socket event", () => {
    it("is emitted for shared views on create, config save, rename, undo and delete", async () => {
      const created = await send("POST", VIEWS, PM, roadmapBody("Tab", "status"));
      const id = created.body.body.id;
      await send("PUT", `${VIEWS}/${id}`, PM, { config: config("priority") });
      await send("PUT", `${VIEWS}/${id}`, PM, { name: "Renamed" });
      await send("POST", `${VIEWS}/${id}/undo`, PM);
      await send("DELETE", `${VIEWS}/${id}`, PM);

      const payload = (action: string) => ({ project_id: PROJECT_ID, kind: "view", action, view_id: id });
      expect(emittedEvents()).toEqual(
        ["saved", "saved", "renamed", "undone", "deleted"].map(action => ({
          room: PROJECT_ID,
          event: SocketEvents.ROADMAP_LAYOUT_CHANGED,
          payload: payload(action),
        }))
      );
    });

    it("is not emitted for personal views, which nobody else can see", async () => {
      const created = await send("POST", VIEWS, MEMBER, roadmapBody("Mine", "status", { visibility: "personal" }));
      const id = created.body.body.id;
      await send("PUT", `${VIEWS}/${id}`, MEMBER, { config: config("none") });
      await send("POST", `${VIEWS}/${id}/undo`, MEMBER);
      await send("DELETE", `${VIEWS}/${id}`, MEMBER);
      expect(emitMock).not.toHaveBeenCalled();
    });

    it("is not emitted for List views or for refused requests", async () => {
      await send("POST", VIEWS, MEMBER, { name: "List", config: { version: 1 } });
      await send("POST", VIEWS, MEMBER, roadmapBody("Nope", "status", { visibility: "shared" })); // 403
      await send("POST", VIEWS, PM, roadmapBody("Bad", "red")); // 400
      expect(emitMock).not.toHaveBeenCalled();
    });
  });
});

// ================================================================================================
// The fake database models what the SQL means; these pin the SQL itself, because the undo and limit
// guarantees live in the statements (atomic swap-and-clear, lock-then-count-then-insert).
// ================================================================================================
describe("statement shape (what actually reaches Postgres)", () => {
  const norm = (sql: string) => sql.replace(/\s+/g, " ");
  const find = (re: RegExp) => fake.statements.map(norm).filter(s => re.test(s));
  // Just the SET clause: the trailing SELECT also mentions previous_config (for can_undo).
  const setClause = (sql: string) => /SET (.*?) WHERE/.exec(sql)?.[1] ?? "";

  it("layout save is one upsert that keeps the replaced value as the undo target", async () => {
    await send("PUT", LAYOUT, PM, { task_color: "status" });
    const [sql] = find(/INSERT INTO project_roadmap_layouts/);
    expect(sql).toContain("VALUES ($1, $2, 'default', $3)");
    expect(sql).toContain("ON CONFLICT (project_id) DO UPDATE");
    expect(sql).toContain("previous_task_color = project_roadmap_layouts.task_color");
    expect(sql).toMatch(/task_color = EXCLUDED\.task_color/);
  });

  it("layout undo is one atomic statement that swaps and clears, guarded on there being something to undo", async () => {
    await send("PUT", LAYOUT, PM, { task_color: "status" });
    await send("POST", `${LAYOUT}/undo`, PM);
    const [sql] = find(/UPDATE project_roadmap_layouts/);
    expect(sql).toContain("task_color = previous_task_color");
    expect(sql).toContain("previous_task_color = NULL");
    expect(sql).toContain("WHERE project_id = $1 AND previous_task_color IS NOT NULL");
  });

  it("a Roadmap view config save captures the old config; a tasks-list save does not", async () => {
    const road = fake.seedView({ name: "R", created_by: PM });
    const list = fake.seedView({ name: "L", created_by: PM, base_view: "tasks-list", config: { version: 1 } });
    await send("PUT", `${VIEWS}/${road.id}`, PM, { config: config("status") });
    await send("PUT", `${VIEWS}/${list.id}`, PM, { config: { version: 1 } });
    const [roadSql, listSql] = find(/WITH updated AS \( UPDATE project_saved_views SET/);
    expect(roadSql).toMatch(/previous_config = config, config = \$\d+::JSONB/);
    expect(setClause(listSql)).not.toContain("previous_config");
  });

  it("a rename does not touch previous_config", async () => {
    const road = fake.seedView({ name: "R", created_by: PM });
    await send("PUT", `${VIEWS}/${road.id}`, PM, { name: "R2" });
    const [sql] = find(/WITH updated AS \( UPDATE project_saved_views SET/);
    expect(setClause(sql)).not.toContain("previous_config");
  });

  it("view undo swaps and clears in one statement", async () => {
    const road = fake.seedView({ name: "R", created_by: PM, previous_config: config("status") });
    await send("POST", `${VIEWS}/${road.id}/undo`, PM);
    const [sql] = find(/SET config = previous_config/);
    expect(sql).toContain("config = previous_config, previous_config = NULL");
  });

  it("create locks the project row, then counts, then inserts, inside one transaction", async () => {
    await send("POST", VIEWS, PM, roadmapBody("Tab"));
    const all = fake.statements.map(norm);
    const at = (re: RegExp) => all.findIndex(s => re.test(s));
    const order = [
      /^BEGIN$/,
      /SELECT id FROM projects WHERE id = \$1 FOR UPDATE/,
      /COUNT\(\*\) FILTER/,
      /INSERT INTO project_saved_views/,
      /^COMMIT$/,
    ].map(at);
    expect(order.every(i => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("the Roadmap limit and the List limit are counted separately", async () => {
    await send("POST", VIEWS, PM, roadmapBody("Tab"));
    const [sql] = find(/COUNT\(\*\) FILTER/);
    expect(sql).toContain("COUNT(*) FILTER (WHERE base_view <> 'roadmap')");
    expect(sql).toContain("COUNT(*) FILTER (WHERE base_view = 'roadmap')");
  });

  it("the list query returns shared views plus only the caller's own personal ones", async () => {
    await send("GET", VIEWS, MEMBER);
    const [sql] = find(/FROM project_saved_views sv WHERE/);
    expect(sql).toContain("(sv.visibility = 'shared' OR sv.created_by = $2)");
  });
});

// ================================================================================================
// Removing a member deletes their personal Roadmap views only
// ================================================================================================
describe("member removal and personal Roadmap views", () => {
  const seedMixed = () => {
    const leaving = {
      personalRoadmap: fake.seedView({ name: "Leaver personal", created_by: MEMBER, visibility: "personal" }),
      sharedRoadmap: fake.seedView({ name: "Leaver shared", created_by: MEMBER, visibility: "shared" }),
      list: fake.seedView({ name: "Leaver list", created_by: MEMBER, base_view: "tasks-list", config: { version: 1 } }),
    };
    const others = {
      personalRoadmap: fake.seedView({ name: "Other personal", created_by: MEMBER2, visibility: "personal" }),
      sharedRoadmap: fake.seedView({ name: "Other shared", created_by: PM, visibility: "shared" }),
    };
    const elsewhere = fake.seedView({
      name: "Leaver personal elsewhere", created_by: MEMBER, visibility: "personal", project_id: OTHER_PROJECT_ID,
    });
    return { leaving, others, elsewhere };
  };

  it("removing someone from a project deletes their personal Roadmap views in that project only", async () => {
    const { leaving, others, elsewhere } = seedMixed();
    await deletePersonalRoadmapViews(MEMBER, [PROJECT_ID], mockedDb as any);

    expect(fake.views).not.toContain(leaving.personalRoadmap);
    expect(fake.views).toEqual(
      expect.arrayContaining([leaving.sharedRoadmap, leaving.list, others.personalRoadmap, others.sharedRoadmap, elsewhere])
    );
    expect(fake.views).toHaveLength(5);
  });

  it("leaving the whole team deletes their personal Roadmap views across the team's projects", async () => {
    const { leaving, others } = seedMixed();
    await deletePersonalRoadmapViewsInTeam(MEMBER, TEAM_ID, mockedDb as any);

    expect(fake.views).not.toContain(leaving.personalRoadmap);
    expect(fake.views).toEqual(expect.arrayContaining([leaving.sharedRoadmap, leaving.list, others.personalRoadmap, others.sharedRoadmap]));
  });

  it("the delete is restricted to the user, to roadmap, and to personal in SQL", async () => {
    await deletePersonalRoadmapViews(MEMBER, [PROJECT_ID], mockedDb as any);
    await deletePersonalRoadmapViewsInTeam(MEMBER, TEAM_ID, mockedDb as any);
    const deletes = fake.statements.filter(s => /DELETE FROM project_saved_views/.test(s));
    expect(deletes).toHaveLength(2);
    for (const sql of deletes) {
      expect(sql).toMatch(/created_by = \$1/);
      expect(sql).toMatch(/base_view = 'roadmap'/);
      expect(sql).toMatch(/visibility = 'personal'/);
    }
  });

  it("does nothing without a user, a team, or any project", async () => {
    seedMixed();
    await deletePersonalRoadmapViews(null, [PROJECT_ID], mockedDb as any);
    await deletePersonalRoadmapViews(undefined, [PROJECT_ID], mockedDb as any);
    await deletePersonalRoadmapViews(MEMBER, [], mockedDb as any);
    await deletePersonalRoadmapViewsInTeam(null, TEAM_ID, mockedDb as any);
    await deletePersonalRoadmapViewsInTeam(MEMBER, "", mockedDb as any);
    expect(fake.statements.filter(s => /DELETE/.test(s))).toHaveLength(0);
    expect(fake.views).toHaveLength(6);
  });
});

// ================================================================================================
// #2610 acceptance scenarios that span several requests or several people
// ================================================================================================
describe("#2610 acceptance: concurrent managers, persistence, downgrade", () => {
  describe("built-in layout: two managers save the same layout", () => {
    it("the last save wins, and undo returns to the value just before it", async () => {
      await send("PUT", LAYOUT, PM, { task_color: "status" });
      await send("PUT", LAYOUT, PM2, { task_color: "priority" }); // later save by another manager

      expect((await send("GET", LAYOUT, MEMBER)).body.body).toEqual({ task_color: "priority", can_undo: true });
      expect(fake.layouts.get(PROJECT_ID)).toMatchObject({ task_color: "priority", updated_by: PM2 });

      // Either manager can undo; it returns to "status" (PM's save), not to "default".
      const undo = await send("POST", `${LAYOUT}/undo`, PM);
      expect(undo.status).toBe(200);
      expect(undo.body.body).toEqual({ task_color: "status", can_undo: false });
      expect((await send("POST", `${LAYOUT}/undo`, PM2)).status).toBe(409); // only one level
    });

    it("simultaneous saves leave one of the two values, never a mix, and undo goes to the other or the earlier one", async () => {
      await send("PUT", LAYOUT, OWNER, { task_color: "none" });
      const [a, b] = await Promise.all([
        send("PUT", LAYOUT, PM, { task_color: "status" }),
        send("PUT", LAYOUT, PM2, { task_color: "priority" }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const final = (await send("GET", LAYOUT, MEMBER)).body.body.task_color;
      expect(["status", "priority"]).toContain(final);
      const undo = (await send("POST", `${LAYOUT}/undo`, PM)).body.body.task_color;
      expect(["none", "status", "priority"]).toContain(undo);
      expect(undo).not.toBe(final);
    });
  });

  describe("shared Roadmap tab: two managers save the same tab", () => {
    it("last save wins for everyone, and undo returns to the one before it", async () => {
      const view = fake.seedView({ name: "Board view", created_by: PM, visibility: "shared", config: config("status") });
      await send("PUT", `${VIEWS}/${view.id}`, PM, { config: config("priority") });
      await send("PUT", `${VIEWS}/${view.id}`, PM2, { config: config("none") });

      const seenByMember = (await send("GET", VIEWS, MEMBER)).body.body.find((v: { id: string }) => v.id === view.id);
      expect(seenByMember.config).toEqual(config("none"));

      const undo = await send("POST", `${VIEWS}/${view.id}/undo`, PM);
      expect(undo.body.body).toMatchObject({ config: config("priority"), can_undo: false });
      expect((await send("POST", `${VIEWS}/${view.id}/undo`, PM2)).status).toBe(409);
    });
  });

  describe("saved tab persists and is visible to another member", () => {
    it("a manager's shared tab and its saved rule show for a member on their next load; a member's personal tab does not", async () => {
      const shared = await send("POST", VIEWS, PM, roadmapBody("Team status", "status", { visibility: "shared" }));
      const personal = await send("POST", VIEWS, MEMBER, roadmapBody("Mine", "priority", { visibility: "personal" }));
      expect([shared.status, personal.status]).toEqual([200, 200]);

      const list = async (user: string) =>
        (await send("GET", VIEWS, user)).body.body.map((v: { name: string; config: { task_color: string } }) => [v.name, v.config.task_color]);
      expect(await list(MEMBER2)).toEqual([["Team status", "status"]]); // shared only
      expect(await list(MEMBER)).toEqual([["Team status", "status"], ["Mine", "priority"]]);
    });
  });

  describe("Save as new tab leaves the source alone", () => {
    it("creating a tab does not touch the built-in layout or any other tab", async () => {
      await send("PUT", LAYOUT, PM, { task_color: "status" });
      const other = fake.seedView({ name: "Existing", created_by: PM, visibility: "shared", config: config("priority") });
      const layoutBefore = { ...fake.layouts.get(PROJECT_ID)! };
      const otherBefore = JSON.stringify(other);

      const res = await send("POST", VIEWS, PM, roadmapBody("From preview", "none", { visibility: "shared" }));
      expect(res.status).toBe(200);
      expect(fake.layouts.get(PROJECT_ID)).toEqual(layoutBefore);
      expect(JSON.stringify(fake.views.find(v => v.id === other.id))).toBe(otherBefore);
      expect((await send("GET", LAYOUT, PM)).body.body).toEqual({ task_color: "status", can_undo: true });
    });
  });

  describe("downgrade from Business and upgrade again", () => {
    it("built-in layout: refused on Pro, data kept, and exactly as saved after upgrading (undo included)", async () => {
      await send("PUT", LAYOUT, PM, { task_color: "status" });
      await send("PUT", LAYOUT, PM, { task_color: "priority" });
      const stored = { ...fake.layouts.get(PROJECT_ID)! };

      for (const [method, path, body] of [
        ["GET", LAYOUT, undefined],
        ["PUT", LAYOUT, { task_color: "none" }],
        ["POST", `${LAYOUT}/undo`, undefined],
      ] as const) {
        expect((await send(method, path, OWNER, body, "Pro")).status).toBe(403);
      }
      expect(fake.layouts.get(PROJECT_ID)).toEqual(stored); // kept, nothing applied or changed

      const back = await send("GET", LAYOUT, MEMBER); // Business again
      expect(back.body.body).toEqual({ task_color: "priority", can_undo: true });
      expect((await send("POST", `${LAYOUT}/undo`, PM)).body.body.task_color).toBe("status");
    });

    it("tabs: hidden and untouchable on Pro, back with config, undo step and visibility after upgrading", async () => {
      const shared = fake.seedView({ name: "Shared", created_by: PM, visibility: "shared", config: config("priority"), previous_config: config("status") });
      const personal = fake.seedView({ name: "Mine", created_by: MEMBER, visibility: "personal", config: config("none") });
      const snapshot = JSON.stringify(fake.views);

      const names = async (user: string, plan: string) =>
        (await send("GET", VIEWS, user, undefined, plan)).body.body.map((v: { name: string }) => v.name);
      expect(await names(MEMBER, "Pro")).toEqual([]);
      expect((await send("PUT", `${VIEWS}/${shared.id}`, PM, { config: config("status") }, "Pro")).status).toBe(403);
      expect((await send("DELETE", `${VIEWS}/${personal.id}`, MEMBER, undefined, "Pro")).status).toBe(403);
      expect(JSON.stringify(fake.views)).toBe(snapshot);

      expect(await names(MEMBER, "Business")).toEqual(["Shared", "Mine"]);
      expect((await send("POST", `${VIEWS}/${shared.id}/undo`, PM)).body.body.config).toEqual(config("status"));
    });

    it("a tab kept through a downgrade still counts toward the 3-tab limit", async () => {
      for (const name of ["A", "B", "C"]) fake.seedView({ name, created_by: PM, visibility: "shared" });
      const res = await send("POST", VIEWS, PM, roadmapBody("D"));
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(fake.views).toHaveLength(ROADMAP_SAVED_VIEWS_PER_PROJECT_LIMIT);
    });
  });
});

// ================================================================================================
// Review follow-ups: removal racing a create, and the plan of a switched-to workspace.
describe("personal tab created while its owner is being removed", () => {
  it("is refused once the membership is gone, even though the access check had passed", async () => {
    mockedDb.connect.mockImplementation(async () => {
      fake.users.get(MEMBER)!.projectAccess = null; // removal commits after the access check
      return fake.connect();
    });

    const reply = await send("POST", VIEWS, MEMBER, roadmapBody("Mine", "status", { visibility: "personal" }));

    expect(reply.status).toBe(403);
    expect(fake.roadmapViews()).toHaveLength(0);
  });
});

describe("plan of the project's workspace", () => {
  const user = { team_id: TEAM_ID, subscription_type: "PADDLE", plan_name: "Business" };

  it("uses the session plan when the request stayed in its workspace", async () => {
    await expect(canUseFeatureInProject({ user } as any, "roadmap_layout")).resolves.toBe(true);
  });

  it("looks the plan up by team after verifyProjectAccess switched workspace", async () => {
    (checkTeamSubscriptionStatus as jest.Mock).mockResolvedValueOnce({ subscription_type: "PADDLE", plan_name: "Pro" });
    await expect(
      canUseFeatureInProject({ user, switchedWorkspace: true } as any, "roadmap_layout")
    ).resolves.toBe(false);
    expect(checkTeamSubscriptionStatus).toHaveBeenLastCalledWith(TEAM_ID);
  });
});
