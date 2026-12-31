jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../passport/deserialize", () => ({
  deserialize: jest.fn(),
  deserializeInTeam: jest.fn(),
}));
jest.mock("../shared/utils", () => ({
  log_error: jest.fn(),
  isLocalServer: () => false,
  isProduction: () => false,
  sanitizePlainText: (s: string) => s.replace(/<[^>]*>/g, "").trim(),
  sanitizeRichTextDescription: (s: string) => s,
  toActivityLogPlainText: (s: string | null) => s,
}));
jest.mock("../shared/entitlements/gates", () => ({
  canUseFeature: jest.fn(() => true),
}));
jest.mock("../shared/project-role-permissions", () => ({
  getVisibleProjectIds: jest.fn(),
  checkProjectRolePermission: jest.fn().mockResolvedValue({ allowed: true }),
}));
jest.mock("../middlewares/read-only-member-middleware", () => ({
  isRestrictedInTeam: jest.fn().mockResolvedValue(false),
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
import {
  createProjectBodySchema,
  createTaskBodySchema,
  createTaskCommentBodySchema,
  createTaskTimeLogBodySchema,
  updateTaskBodySchema,
} from "../public-api/validation";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedDeserialize = deserialize as jest.Mock;
const mockedDeserializeInTeam = deserializeInTeam as jest.Mock;

const RAW_KEY = `${PUBLIC_API_KEY_PREFIX}write_unit_secret_123`;
const KEY_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const TEAM_A = "33333333-3333-4333-8333-333333333333";
const ORG_A = "55555555-5555-4555-8555-555555555555";
const PROJ_1 = "66666666-6666-4666-8666-666666666666";
const TASK_1 = "88888888-8888-4888-8888-888888888888";

const makeKeyRow = (scopes: string[]) => ({
  id: KEY_ID,
  user_id: USER_ID,
  team_id: TEAM_A,
  organization_id: ORG_A,
  name: "Write Unit Key",
  key_prefix: "wlz_pat_writ",
  scopes,
});

const ownerSession = {
  id: USER_ID,
  name: "Owner",
  email: "owner@example.com",
  team_id: TEAM_A,
  team_name: "Team A",
  organization_id: ORG_A,
  owner: true,
  is_admin: true,
  is_guest: false,
  role_name: "Owner",
  entitlements: {
    tier: "business",
    features: ["public_api"],
    guest_limit: -1,
    seat_limit: -1,
    primary_source: "paddle_billing",
    enforced: false,
  },
};

describe("Public API (/v1) write validation, scopes, and error format", () => {
  let server: Server;
  let baseUrl: string;
  let keyScopes: string[] = ["read"];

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
    jest.clearAllMocks();
    keyScopes = ["read"];
    mockedDeserialize.mockImplementation((_u, done) => done(null, ownerSession));
    mockedDeserializeInTeam.mockImplementation((_u, _t, done) => done(null, ownerSession));
    mockedDb.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM api_keys k") && params?.[0] === hashToken(RAW_KEY)) {
        return createQueryResult([makeKeyRow(keyScopes)]) as any;
      }
      if (sql.includes("INTO public_api_rate_counters")) {
        return createQueryResult([{ count: 1 }]) as any;
      }
      return createQueryResult([]) as any;
    });
  });

  it("refuses read-only API keys with 403 insufficient_scope on all write endpoints", async () => {
    keyScopes = ["read"];
    const requests = [
      ["POST", "/v1/projects", { name: "New Project" }],
      ["POST", "/v1/tasks", { project_id: PROJ_1, name: "New Task" }],
      ["PATCH", `/v1/tasks/${TASK_1}`, { name: "Updated Task" }],
      ["POST", `/v1/tasks/${TASK_1}/comments`, { content: "Hi" }],
      ["POST", `/v1/tasks/${TASK_1}/time-logs`, { seconds: 60 }],
    ] as const;

    for (const [method, path, body] of requests) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${RAW_KEY}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      const json = await res.json();
      expect(json.error).toMatchObject({
        code: "insufficient_scope",
      });
      expect(typeof json.error.message).toBe("string");
      expect(json.error.request_id).toMatch(/^req_/);
    }
  });

  it("returns 400 invalid_request in standard error envelope for empty PATCH and unknown fields", async () => {
    keyScopes = ["read", "write"];

    const emptyPatch = await fetch(`${baseUrl}/v1/tasks/${TASK_1}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${RAW_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(emptyPatch.status).toBe(400);
    expect((await emptyPatch.json()).error.code).toBe("invalid_request");

    const unknownField = await fetch(`${baseUrl}/v1/projects`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Proj", unexpected: true }),
    });
    expect(unknownField.status).toBe(400);
    expect((await unknownField.json()).error.code).toBe("invalid_request");
  });

  it("returns 400 invalid_json for malformed JSON body on write endpoints", async () => {
    keyScopes = ["read", "write"];
    const res = await fetch(`${baseUrl}/v1/projects`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_KEY}`,
        "content-type": "application/json",
      },
      body: "{bad json",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("invalid_json");
  });

  it("enforces strict zod schema rules across all write bodies", () => {
    expect(createProjectBodySchema.safeParse({ name: "  " }).success).toBe(false);
    expect(createProjectBodySchema.safeParse({ name: "A".repeat(101) }).success).toBe(false);
    expect(createProjectBodySchema.safeParse({ name: "OK", key: "TOOLONG" }).success).toBe(false);
    expect(createProjectBodySchema.safeParse({ name: "OK", color: "red" }).success).toBe(false);
    expect(createProjectBodySchema.safeParse({ name: "OK", notes: "N".repeat(501) }).success).toBe(false);
    expect(
      createProjectBodySchema.safeParse({
        name: "OK",
        start_date: "2026-05-10",
        end_date: "2026-05-01",
      }).success
    ).toBe(false);
    expect(
      createProjectBodySchema.safeParse({ name: "OK", start_date: "2026-02-30" }).success
    ).toBe(false);
    expect(createProjectBodySchema.safeParse({ name: "OK", extra: 1 }).success).toBe(false);
    expect(createProjectBodySchema.safeParse({ name: "OK", color: "#1890ff", key: "WEB" }).success).toBe(true);

    expect(createTaskBodySchema.safeParse({ project_id: PROJ_1, name: "T" }).success).toBe(true);
    expect(
      createTaskBodySchema.safeParse({ project_id: PROJ_1, name: "T", description: "D".repeat(4001) }).success
    ).toBe(false);
    expect(
      createTaskBodySchema.safeParse({
        project_id: PROJ_1,
        name: "T",
        assignee_ids: Array.from({ length: 21 }, () => PROJ_1),
      }).success
    ).toBe(false);
    expect(
      createTaskBodySchema.safeParse({
        project_id: PROJ_1,
        name: "T",
        start_date: "2026-06-10",
        end_date: "2026-06-09",
      }).success
    ).toBe(false);

    expect(updateTaskBodySchema.safeParse({}).success).toBe(false);
    expect(updateTaskBodySchema.safeParse({ description: null }).success).toBe(true);
    expect(updateTaskBodySchema.safeParse({ start_date: null, end_date: null }).success).toBe(true);
    expect(updateTaskBodySchema.safeParse({ status_id: null }).success).toBe(false);
    expect(updateTaskBodySchema.safeParse({ priority_id: null }).success).toBe(false);
    expect(updateTaskBodySchema.safeParse({ name: null }).success).toBe(false);
    expect(updateTaskBodySchema.safeParse({ assignee_ids: [] }).success).toBe(true);

    expect(createTaskCommentBodySchema.safeParse({ content: "  " }).success).toBe(false);
    expect(createTaskCommentBodySchema.safeParse({ content: "C".repeat(5001) }).success).toBe(false);
    expect(createTaskCommentBodySchema.safeParse({ content: "Hello", html: true }).success).toBe(false);
    expect(createTaskCommentBodySchema.safeParse({ content: "Hello" }).success).toBe(true);

    expect(createTaskTimeLogBodySchema.safeParse({ seconds: 0 }).success).toBe(false);
    expect(createTaskTimeLogBodySchema.safeParse({ seconds: 86_401 }).success).toBe(false);
    expect(createTaskTimeLogBodySchema.safeParse({ seconds: 120.5 }).success).toBe(false);
    expect(
      createTaskTimeLogBodySchema.safeParse({ seconds: 300, description: "D".repeat(501) }).success
    ).toBe(false);
    expect(
      createTaskTimeLogBodySchema.safeParse({ seconds: 300, logged_at: "2026-04-01" }).success
    ).toBe(true);
    expect(
      createTaskTimeLogBodySchema.safeParse({ seconds: 300, logged_at: "2026-04-01T10:00:00Z" }).success
    ).toBe(true);
  });
});
