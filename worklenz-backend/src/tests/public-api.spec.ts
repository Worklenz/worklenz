jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));
jest.mock("../passport/deserialize", () => ({
  deserialize: jest.fn(),
  deserializeInTeam: jest.fn(),
}));
jest.mock("../shared/utils", () => ({
  log_error: jest.fn(),
  isLocalServer: () => false,
  isProduction: () => false,
}));
jest.mock("../shared/entitlements/gates", () => ({
  canUseFeature: jest.fn(() => true),
}));
jest.mock("../shared/project-role-permissions", () => ({
  getVisibleProjectIds: jest.fn(),
}));
jest.mock("../shared/status-category-order", () => ({
  resolveProjectCategoryOrder: jest.fn(),
}));
jest.mock("../shared/time-entries-visibility", () => ({
  resolveTimeEntriesVisibilityScope: jest.fn(),
  buildTimeEntriesScopePredicate: jest.fn(),
}));

import express from "express";
import { Server } from "http";
import { AddressInfo } from "net";
import db from "../config/db";
import { hashToken } from "../mcp/tokens";
import { deserialize, deserializeInTeam } from "../passport/deserialize";
import { PUBLIC_API_KEY_PREFIX } from "../public-api/config";
import { isPublicApiPath, sendPublicApiError } from "../public-api/errors";
import publicApiRouter from "../public-api/router";
import { checkPublicApiRateLimit } from "../public-api/rate-limit";
import { canUseFeature } from "../shared/entitlements/gates";
import { getVisibleProjectIds } from "../shared/project-role-permissions";
import { resolveProjectCategoryOrder } from "../shared/status-category-order";
import {
  buildTimeEntriesScopePredicate,
  resolveTimeEntriesVisibilityScope,
} from "../shared/time-entries-visibility";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedDeserialize = deserialize as jest.Mock;
const mockedDeserializeInTeam = deserializeInTeam as jest.Mock;
const mockedCanUseFeature = canUseFeature as jest.Mock;
const mockedVisibleProjects = getVisibleProjectIds as jest.Mock;
const mockedCategoryOrder = resolveProjectCategoryOrder as jest.Mock;
const mockedTimeScope = resolveTimeEntriesVisibilityScope as jest.Mock;
const mockedTimePredicate = buildTimeEntriesScopePredicate as jest.Mock;

const RAW_KEY = `${PUBLIC_API_KEY_PREFIX}test_secret_value_123`;
const KEY_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const TEAM_A = "33333333-3333-4333-8333-333333333333";
const TEAM_B = "44444444-4444-4444-8444-444444444444";
const ORG_A = "55555555-5555-4555-8555-555555555555";
const PROJ_1 = "66666666-6666-4666-8666-666666666666";
const PROJ_2 = "77777777-7777-4777-8777-777777777777";
const TASK_1 = "88888888-8888-4888-8888-888888888888";
const STATUS_1 = "99999999-9999-4999-8999-999999999999";
const CLIENT_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LOG_1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const keyRow = (overrides: Record<string, unknown> = {}) => ({
  id: KEY_ID,
  user_id: USER_ID,
  team_id: TEAM_A,
  organization_id: ORG_A,
  name: "Zapier",
  key_prefix: "wlz_pat_test",
  scopes: ["read"],
  ...overrides,
});

const ownerSession = (teamId = TEAM_A, overrides: Record<string, unknown> = {}) => ({
  id: USER_ID,
  name: "Alice",
  email: "alice@example.com",
  team_id: teamId,
  team_name: teamId === TEAM_A ? "Team A" : "Team B",
  organization_id: ORG_A,
  owner: true,
  is_admin: true,
  is_guest: false,
  role_name: "Owner",
  entitlements: { tier: "pro", features: ["public_api"], guest_limit: -1, seat_limit: -1, primary_source: "paddle_billing", enforced: false },
  ...overrides,
});

describe("Public API (/v1)", () => {
  let server: Server;
  let baseUrl: string;
  let dbHandler: (sql: string, params?: unknown[]) => Promise<unknown>;

  beforeAll((done) => {
    const app = express();
    app.use(express.json());
    app.use((err: any, req: any, res: any, next: any) => {
      if (isPublicApiPath(req.originalUrl || req.url) && err instanceof SyntaxError && err.status === 400) {
        return sendPublicApiError(req, res, 400, "invalid_json", "Malformed JSON request body.");
      }
      return next(err);
    });
    app.use("/v1", publicApiRouter);
    server = app.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });

  afterAll((done) => {
    server.close(done);
  });

  beforeEach(() => {
    jest.resetAllMocks();
    mockedCanUseFeature.mockReturnValue(true);
    mockedDeserialize.mockImplementation((_u, done) => done(null, ownerSession(TEAM_A)));
    mockedDeserializeInTeam.mockImplementation((_u, teamId, done) => done(null, ownerSession(teamId)));
    mockedVisibleProjects.mockResolvedValue([PROJ_1]);
    mockedCategoryOrder.mockResolvedValue([STATUS_1]);
    mockedTimeScope.mockResolvedValue({ teamWide: true, hasExpandedScope: true, expandedProjectIds: [] });
    mockedTimePredicate.mockReturnValue({ clause: "TRUE", nextParamIdx: 4 });

    dbHandler = async (sql: string) => {
      if (sql.includes("FROM api_keys k")) return createQueryResult([keyRow()]);
      if (sql.includes("INSERT INTO public_api_rate_counters")) return createQueryResult([{ count: 1 }]);
      if (sql.includes("UPDATE api_keys")) return createQueryResult([]);
      if (sql.includes("INSERT INTO public_api_usage_logs")) return createQueryResult([]);
      return createQueryResult([]);
    };
    mockedDb.query.mockImplementation((sql: string, params?: unknown[]) => dbHandler(sql, params) as any);
  });

  const get = (path: string, headers: Record<string, string> = { authorization: `Bearer ${RAW_KEY}` }) =>
    fetch(`${baseUrl}${path}`, { method: "GET", headers });

  describe("authentication and isolation", () => {
    it("refuses missing Authorization header, cookies only, and MCP tokens (wlz_at_)", async () => {
      const noAuth = await get("/v1/me", { cookie: "connect.sid=fake-session" });
      expect(noAuth.status).toBe(401);
      expect((await noAuth.json()).error.code).toBe("unauthorized");

      const mcpToken = await get("/v1/me", { authorization: "Bearer wlz_at_some_mcp_token" });
      expect(mcpToken.status).toBe(401);
      const mcpJson = await mcpToken.json();
      expect(mcpJson.error.code).toBe("unauthorized");
      expect(mcpJson.error.message).toContain("MCP tokens");
    });

    it("looks up API keys by SHA-256 hash only and checks active membership, expiry, and revocation", async () => {
      const res = await get("/v1/me");
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      const lookupCall = mockedDb.query.mock.calls.find(([sql]) => String(sql).includes("FROM api_keys k"))!;
      expect(lookupCall[1]).toEqual([hashToken(RAW_KEY)]);
      expect(lookupCall[0]).toContain("tm.active IS TRUE");
      expect(lookupCall[0]).toContain("revoked_at IS NULL");
      expect(lookupCall[0]).toContain("expires_at IS NULL OR k.expires_at > NOW()");
      expect(JSON.stringify(mockedDb.query.mock.calls)).not.toContain(RAW_KEY);
    });

    it("returns 401 for revoked, expired, or removed-member keys", async () => {
      dbHandler = async (sql: string) => {
        if (sql.includes("FROM api_keys k")) return createQueryResult([]);
        return createQueryResult([]);
      };
      const res = await get("/v1/me");
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("unauthorized");
    });

    it("loads the user in the key's own team when another team is active", async () => {
      mockedDeserialize.mockImplementation((_u, done) => done(null, ownerSession(TEAM_B)));
      const res = await get("/v1/me");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.team.id).toBe(TEAM_A);
      expect(body.webhooks).toBe(false);
      expect(mockedDeserializeInTeam).toHaveBeenCalledWith({ id: USER_ID }, TEAM_A, expect.any(Function));
    });

    it("refuses guests and plans without public_api", async () => {
      mockedDeserialize.mockImplementation((_u, done) => done(null, ownerSession(TEAM_A, { is_guest: true })));
      const guestRes = await get("/v1/me");
      expect(guestRes.status).toBe(403);
      expect((await guestRes.json()).error.code).toBe("guest_not_allowed");

      mockedDeserialize.mockImplementation((_u, done) => done(null, ownerSession(TEAM_A)));
      mockedCanUseFeature.mockReturnValue(false);
      const planRes = await get("/v1/me");
      expect(planRes.status).toBe(403);
      expect((await planRes.json()).error.code).toBe("plan_required");
    });

    it("refuses keys lacking the read scope", async () => {
      dbHandler = async (sql: string) => {
        if (sql.includes("FROM api_keys k")) return createQueryResult([keyRow({ scopes: ["write"] })]);
        if (sql.includes("INSERT INTO public_api_rate_counters")) return createQueryResult([{ count: 1 }]);
        return createQueryResult([]);
      };
      const res = await get("/v1/me");
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("insufficient_scope");
    });
  });

  describe("rate limits, usage logs, and error format", () => {
    it("returns 429 with Retry-After when a counter bucket rejects", async () => {
      dbHandler = async (sql: string) => {
        if (sql.includes("FROM api_keys k")) return createQueryResult([keyRow()]);
        if (sql.includes("INSERT INTO public_api_rate_counters")) return createQueryResult([]);
        return createQueryResult([]);
      };
      const res = await get("/v1/me");
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      expect((await res.json()).error.code).toBe("rate_limited");
    });

    it("enforces write bucket separately from read bucket in checkPublicApiRateLimit", async () => {
      const seenBuckets: string[] = [];
      mockedDb.query.mockImplementation(async (_sql: string, params: unknown[] = []) => {
        seenBuckets.push(String(params[0]));
        return createQueryResult([{ count: 1 }]) as any;
      });

      const auth = { apiKeyId: KEY_ID, userId: USER_ID, teamId: TEAM_A, organizationId: ORG_A, scopes: ["read", "write"] as ("read" | "write")[], keyName: "K", keyPrefix: "wlz_pat_k" };
      await checkPublicApiRateLimit(auth, "business", false, 1_700_000_000_000);
      expect(seenBuckets).toEqual([`org:${ORG_A}:all:day`, `key:${KEY_ID}:all:min`]);

      seenBuckets.length = 0;
      await checkPublicApiRateLimit(auth, "business", true, 1_700_000_000_000);
      expect(seenBuckets).toEqual([
        `org:${ORG_A}:all:day`,
        `key:${KEY_ID}:all:min`,
        `key:${KEY_ID}:write:min`,
      ]);
    });

    it("logs endpoint pattern without query parameter values", async () => {
      const res = await get("/v1/projects?search=secret-client-name");
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
      const logCall = mockedDb.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO public_api_usage_logs"));
      expect(logCall).toBeDefined();
      expect(JSON.stringify(logCall)).not.toContain("secret-client-name");
      expect((logCall![1] as unknown[])[5]).toBe("/v1/projects");
    });

    it("returns standard JSON error envelope on unknown paths, malformed JSON, and internal errors", async () => {
      const notFound = await get("/v1/does-not-exist");
      expect(notFound.status).toBe(404);
      const nfBody = await notFound.json();
      expect(nfBody.error.code).toBe("not_found");
      expect(nfBody.error.request_id).toMatch(/^req_/);
      expect(notFound.headers.get("access-control-allow-origin")).toBeNull();

      const badJson = await fetch(`${baseUrl}/v1/projects`, {
        method: "POST",
        headers: { authorization: `Bearer ${RAW_KEY}`, "content-type": "application/json" },
        body: "{bad json",
      });
      expect(badJson.status).toBe(400);
      expect((await badJson.json()).error.code).toBe("invalid_json");

      mockedVisibleProjects.mockRejectedValueOnce(new Error("secret db password leaked"));
      const errRes = await get("/v1/projects");
      expect(errRes.status).toBe(500);
      const errText = await errRes.text();
      expect(errText).not.toContain("secret db password");
      expect(JSON.parse(errText).error.code).toBe("internal_error");
    });
  });

  describe("read endpoints", () => {
    it("GET /v1/projects maps explicit fields, paginates with cursor, and rejects unknown params", async () => {
      const badQuery = await get("/v1/projects?unknown=1");
      expect(badQuery.status).toBe(400);
      expect((await badQuery.json()).error.code).toBe("invalid_request");

      const tooBig = await get("/v1/projects?limit=101");
      expect(tooBig.status).toBe(400);

      dbHandler = async (sql: string) => {
        if (sql.includes("FROM api_keys k")) return createQueryResult([keyRow()]);
        if (sql.includes("INSERT INTO public_api_rate_counters")) return createQueryResult([{ count: 1 }]);
        if (sql.includes("FROM projects p")) {
          return createQueryResult([
            {
              id: PROJ_1, key: "WEB", name: "Website", color_code: "#112233",
              status_id: STATUS_1, status_name: "In Progress", client_id: CLIENT_1, client_name: "Acme",
              owner_id: USER_ID, owner_name: "Alice", start_date: "2026-01-05T00:00:00.000Z", end_date: null,
              archived: false, created_at: "2026-12-30T10:00:00.000Z", updated_at: "2026-12-31T10:00:00.000Z",
              cursor_at: "2026-12-30T10:00:00.000000Z",
              secret_internal_col: "must-not-leak",
            },
            {
              id: PROJ_2, key: "APP", name: "Mobile", color_code: "#445566",
              status_id: null, status_name: null, client_id: null, client_name: null,
              owner_id: USER_ID, owner_name: "Alice", start_date: null, end_date: null,
              archived: false, created_at: "2026-12-29T10:00:00.000Z", updated_at: "2026-12-29T10:00:00.000Z",
            },
          ]);
        }
        return createQueryResult([]);
      };

      const res = await get("/v1/projects?limit=1");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toHaveLength(1);
      expect(body.data[0].start_date).toBe("2026-01-05");
      expect(body.data[0].secret_internal_col).toBeUndefined();
      expect(typeof body.next_cursor).toBe("string");
    });

    it("GET /v1/projects/:id/statuses returns 404 when project is not visible and statuses when visible", async () => {
      mockedVisibleProjects.mockResolvedValueOnce([]);
      const hidden = await get(`/v1/projects/${PROJ_2}/statuses`);
      expect(hidden.status).toBe(404);
      expect((await hidden.json()).error.code).toBe("not_found");

      dbHandler = async (sql: string) => {
        if (sql.includes("FROM api_keys k")) return createQueryResult([keyRow()]);
        if (sql.includes("INSERT INTO public_api_rate_counters")) return createQueryResult([{ count: 1 }]);
        if (sql.includes("FROM task_statuses ts")) {
          return createQueryResult([
            { id: STATUS_1, name: "To Do", color_code: "#ccc", category_id: CLIENT_1, category_name: "To Do", is_todo: true, is_doing: false, is_done: false, sort_order: 0 },
          ]);
        }
        return createQueryResult([]);
      };
      const ok = await get(`/v1/projects/${PROJ_1}/statuses`);
      expect(ok.status).toBe(200);
      expect((await ok.json()).data[0]).toEqual({
        id: STATUS_1,
        name: "To Do",
        color: "#ccc",
        sort_order: 0,
        category: { id: CLIENT_1, name: "To Do", is_todo: true, is_doing: false, is_done: false },
      });
    });

    it("GET /v1/members, /v1/clients, /v1/tasks, /v1/time-logs return explicit shapes", async () => {
      dbHandler = async (sql: string) => {
        if (sql.includes("FROM api_keys k")) return createQueryResult([keyRow()]);
        if (sql.includes("INSERT INTO public_api_rate_counters")) return createQueryResult([{ count: 1 }]);
        if (sql.includes("FROM team_members tm")) {
          return createQueryResult([
            { id: MEMBER_1, user_id: USER_ID, name: "Alice", email: "alice@example.com", role_name: "Owner", active: true, created_at: "2026-01-01T00:00:00.000Z" },
          ]);
        }
        if (sql.includes("FROM clients c")) {
          return createQueryResult([
            { id: CLIENT_1, name: "Acme", status: "active", email: "hidden@acme.com", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z" },
          ]);
        }
        if (sql.includes("FROM tasks t")) {
          return createQueryResult([
            {
              id: TASK_1, task_no: 12, name: "Build API", description: "Details",
              project_id: PROJ_1, project_key: "WEB", project_name: "Website",
              status_id: STATUS_1, status_name: "Done", status_is_done: true,
              priority_id: null, priority_name: null, parent_task_id: null,
              assignees: [{ id: MEMBER_1, user_id: USER_ID, name: "Alice" }],
              start_date: null, end_date: "2026-12-31T00:00:00.000Z",
              done: false, completed_at: "2026-12-31T08:00:00.000Z", archived: false,
              created_at: "2026-12-30T08:00:00.000Z", updated_at: "2026-12-31T08:00:00.000Z",
            },
          ]);
        }
        if (sql.includes("FROM task_work_log twl")) {
          return createQueryResult([
            {
              id: LOG_1, task_id: TASK_1, task_no: 12, task_name: "Build API",
              project_id: PROJ_1, project_key: "WEB", project_name: "Website",
              user_id: USER_ID, user_name: "Alice", time_spent: "3600",
              description: "Worked on it", logged_by_timer: false,
              created_at: "2026-12-31T08:00:00.000Z", updated_at: "2026-12-31T08:00:00.000Z",
            },
          ]);
        }
        return createQueryResult([]);
      };

      const members = await (await get("/v1/members")).json();
      expect(members.data[0].id).toBe(MEMBER_1);
      expect(members.data[0].email).toBe("alice@example.com");

      const clients = await (await get("/v1/clients")).json();
      expect(clients.data[0].name).toBe("Acme");
      expect(clients.data[0].email).toBeUndefined();

      const tasks = await (await get("/v1/tasks?updated_since=2026-12-01T00:00:00Z")).json();
      expect(tasks.data[0].key).toBe("WEB-12");
      expect(tasks.data[0].completed).toBe(true);
      expect(tasks.data[0].end_date).toBe("2026-12-31");

      const logs = await (await get("/v1/time-logs?date_from=2026-12-01&date_to=2026-12-31")).json();
      expect(logs.data[0].seconds).toBe(3600);
      expect(logs.data[0].task.key).toBe("WEB-12");

      const badDates = await get("/v1/time-logs?date_from=2026-12-31&date_to=2026-12-01");
      expect(badDates.status).toBe(400);
    });
  });
});
