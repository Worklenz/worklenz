process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
process.env.FRONTEND_URL = "app.example.com";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), isLocalServer: () => false }));
jest.mock("../shared/paddle-utils");
jest.mock("../passport/deserialize", () => ({ deserialize: jest.fn(), deserializeInTeam: jest.fn() }));
jest.mock("../mcp/rate-limit", () => ({ checkRateLimit: jest.fn().mockResolvedValue({ allowed: true }) }));
jest.mock("../mcp/audit", () => ({ recordToolCall: jest.fn() }));

import db from "../config/db";
import { deserialize, deserializeInTeam } from "../passport/deserialize";
import { recordToolCall } from "../mcp/audit";
import { checkRateLimit } from "../mcp/rate-limit";
import { mcpBearerAuth, skipForMcp } from "../middlewares/mcp-bearer-auth";
import { findMcpRoute } from "../mcp/route-allowlist";
import { ACCESS_TOKEN_PREFIX, generateToken, hashToken, readBearerToken } from "../mcp/tokens";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedDeserialize = deserialize as jest.Mock;
const mockedDeserializeInTeam = deserializeInTeam as jest.Mock;

const TOKEN = `${ACCESS_TOKEN_PREFIX}abc123`;
const connection = (overrides: Record<string, unknown> = {}) => ({
  id: "c-1", user_id: "u-1", team_id: "t-1", organization_id: "o-1",
  scopes: ["read"], client_name: "Claude", ...overrides,
});
const businessUser = { id: "u-1", team_id: "t-1", subscription_type: "PADDLE", plan_name: "Business Plan" };
const proLtdUser = { id: "u-1", team_id: "t-1", subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 2 };

const run = async (
  { header = `Bearer ${TOKEN}`, method = "GET", url = "/api/v1/projects?size=5" } = {},
) => {
  const req = createMockRequest({ headers: header ? { authorization: header } : {}, method, originalUrl: url });
  const res = createMockResponse();
  const next = jest.fn();
  await mcpBearerAuth(req, res, next);
  return { req, res, next };
};

describe("mcpBearerAuth", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedDb.query.mockResolvedValue(createQueryResult([]));
    mockedDeserialize.mockImplementation((_u, done) => done(null, businessUser));
    (checkRateLimit as jest.Mock).mockResolvedValue({ allowed: true });
  });

  it("ignores requests without an MCP token and never touches the database", async () => {
    for (const header of ["", "Bearer something-else", "Basic abc"]) {
      const { next, req } = await run({ header });
      expect(next).toHaveBeenCalledTimes(1);
      expect(req.mcpAuth).toBeUndefined();
    }
    expect(mockedDb.query).not.toHaveBeenCalled();
  });

  it("rejects an unknown or expired token with 401 and a WWW-Authenticate header", async () => {
    const { res, next } = await run();
    expect(res.statusCode).toBe(401);
    expect(res.body.body.code).toBe("invalid_token");
    expect(res.setHeader).toHaveBeenCalledWith("WWW-Authenticate", expect.stringContaining("invalid_token"));
    expect(next).not.toHaveBeenCalled();
  });

  it("looks the token up by its hash, never the raw value, and requires active team membership", async () => {
    await run();
    const [sql, params] = mockedDb.query.mock.calls[0] as [string, string[]];
    expect(params).toEqual([hashToken(TOKEN)]);
    expect(sql).toContain("JOIN team_members tm");
    expect(sql).toContain("tm.active IS TRUE");
    expect(JSON.stringify(mockedDb.query.mock.calls)).not.toContain(TOKEN);
  });

  it("refuses routes outside the allowlist before loading the user", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection()]));
    const { res, next } = await run({ url: "/api/v1/clients/portal/requests" });
    expect(res.statusCode).toBe(403);
    expect(res.body.body.code).toBe("route_not_allowed");
    expect(mockedDeserialize).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("allows routes on the allowlist such as /api/v1/tasks/info", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection()]));
    const { next } = await run({ url: "/api/v1/tasks/info?task_id=1" });
    expect(next).toHaveBeenCalled();
  });

  it("refuses a connection that lacks the required scope", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection({ scopes: ["write"] })]));
    const { res } = await run();
    expect(res.statusCode).toBe(403);
    expect(res.body.body.code).toBe("insufficient_scope");
  });

  it("loads the connection's workspace when the user is working in another one", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection({ team_id: "t-other" })]));
    mockedDeserializeInTeam.mockImplementation((_u, teamId, done) => done(null, { ...businessUser, team_id: teamId }));
    const { req, next } = await run();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user.team_id).toBe("t-other");
    expect(mockedDeserializeInTeam.mock.calls[0][1]).toBe("t-other");
  });

  it("does not build a special session when the workspaces already match", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection()]));
    await run();
    expect(mockedDeserialize).toHaveBeenCalledTimes(1);
    expect(mockedDeserializeInTeam).not.toHaveBeenCalled();
  });

  it("refuses when the session cannot be built for the connection's workspace", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection({ team_id: "t-other" })]));
    mockedDeserializeInTeam.mockImplementation((_u, _teamId, done) => done(null, businessUser));
    const { res, next } = await run();
    expect(res.statusCode).toBe(403);
    expect(res.body.body.code).toBe("workspace_mismatch");
    expect(next).not.toHaveBeenCalled();
  });

const FINANCE_URL = "/api/v1/project-finance/project/00000000-0000-0000-0000-000000000001/tasks";

  it("applies the plan of the connection's workspace, not of the active one", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection({ team_id: "t-other" })]));
    mockedDeserializeInTeam.mockImplementation((_u, teamId, done) => done(null, { ...proLtdUser, team_id: teamId }));
    const { res, next } = await run({ url: FINANCE_URL });
    expect(res.statusCode).toBe(403);
    expect(res.body.body.code).toBe("plan_required");
    expect(next).not.toHaveBeenCalled();
  });

  it("refuses guests even on a Business workspace", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection()]));
    mockedDeserialize.mockImplementation((_u, done) => done(null, { ...businessUser, is_guest: true }));
    const { res, next } = await run();
    expect(res.statusCode).toBe(403);
    expect(res.body.body.code).toBe("guest_not_allowed");
    expect(next).not.toHaveBeenCalled();
  });

  it("points clients at the resource metadata in its authentication challenge", async () => {
    const { res } = await run();
    expect(res.setHeader).toHaveBeenCalledWith(
      "WWW-Authenticate",
      expect.stringContaining("/.well-known/oauth-protected-resource")
    );
  });

  it("allows Free, Pro, and LTD accounts on core routes and attaches planTier", async () => {
    mockedDb.query.mockResolvedValue(createQueryResult([connection()]));
    for (const [user, expectedTier] of [
      [{ id: "u-1", team_id: "t-1", subscription_type: "FREE" }, "free"],
      [{ ...businessUser, plan_name: "Pro" }, "pro"],
      [proLtdUser, "pro"],
    ] as const) {
      mockedDeserialize.mockImplementation((_u, done) => done(null, user));
      const { req, res, next } = await run();
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.statusCode).toBe(200);
      expect(req.mcpAuth?.planTier).toBe(expectedTier);
    }
  });

  it("blocks Free, Pro, and LTD accounts on finance_module routes even when ENTITLEMENTS_ENFORCE is off", async () => {
    const previous = process.env.ENTITLEMENTS_ENFORCE;
    process.env.ENTITLEMENTS_ENFORCE = "off";
    try {
      mockedDb.query.mockResolvedValue(createQueryResult([connection()]));
      for (const user of [proLtdUser, { ...businessUser, plan_name: "Pro" }, { id: "u-1", team_id: "t-1", subscription_type: "FREE" }]) {
        mockedDeserialize.mockImplementation((_u, done) => done(null, user));
        const { req, res, next } = await run({ url: FINANCE_URL });
        expect(res.statusCode).toBe(403);
        expect(res.body.body.code).toBe("plan_required");
        expect(res.body.message).toBe("This feature requires a Business plan.");
        expect(req.mcpAuth).toBeUndefined();
        expect(next).not.toHaveBeenCalled();
      }
    } finally {
      if (previous === undefined) delete process.env.ENTITLEMENTS_ENFORCE;
      else process.env.ENTITLEMENTS_ENFORCE = previous;
    }
  });

  it("refuses self-hosted deployments with a deployment-accurate message", async () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";
    try {
      mockedDb.query.mockResolvedValueOnce(createQueryResult([connection()]));
      const { res, next } = await run();
      expect(res.statusCode).toBe(403);
      expect(res.body.body.code).toBe("plan_required");
      expect(res.body.message).toBe("Hosted MCP is not available on this deployment.");
      expect(next).not.toHaveBeenCalled();
    } finally {
      process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
    }
  });

  it("refuses finance_module for an LTD workspace whose Business subscription was cancelled", async () => {
    mockedDb.query.mockResolvedValue(createQueryResult([connection()]));
    mockedDeserialize.mockImplementation((_u, done) =>
      done(null, { ...proLtdUser, subscription_type: "PADDLE", subscription_status: "deleted", plan_name: "Business AppSumo Expansion (per seat, monthly)" }));
    const { res } = await run({ url: FINANCE_URL });
    expect(res.body.body.code).toBe("plan_required");
  });

  it("authenticates a Business connection and attaches the user, connection, and planTier", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection()])).mockResolvedValue(createQueryResult([]));
    const { req, res, next } = await run();
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(req.user).toBe(businessUser);
    expect(req.mcpAuth).toEqual({
      connectionId: "c-1", userId: "u-1", teamId: "t-1", organizationId: "o-1", scopes: ["read"], clientName: "Claude", planTier: "business",
    });
    expect(mockedDb.query).toHaveBeenCalledWith(expect.stringContaining("UPDATE mcp_connections"), ["c-1"]);
  });

  it("returns 401 when the connection's user no longer exists", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([connection()]));
    mockedDeserialize.mockImplementation((_u, done) => done(null, null));
    const { res } = await run();
    expect(res.statusCode).toBe(401);
  });

  it("returns 500 without leaking details when the lookup fails", async () => {
    mockedDb.query.mockRejectedValueOnce(new Error("connection refused"));
    const { res, next } = await run();
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("connection refused");
    expect(next).not.toHaveBeenCalled();
  });
});

describe("skipForMcp", () => {
  it("skips the handler for MCP requests and runs it otherwise", () => {
    const handler = jest.fn((_req, _res, next) => next());
    const wrapped = skipForMcp(handler);

    const mcpNext = jest.fn();
    wrapped({ mcpAuth: {} } as never, {} as never, mcpNext);
    expect(handler).not.toHaveBeenCalled();
    expect(mcpNext).toHaveBeenCalledTimes(1);

    const sessionNext = jest.fn();
    wrapped({} as never, {} as never, sessionNext);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("findMcpRoute", () => {
  it("allows the project list for GET, with a query string or trailing slash", () => {
    expect(findMcpRoute("GET", "/api/v1/projects")?.scope).toBe("read");
    expect(findMcpRoute("get", "/api/v1/projects?size=5&index=2")?.scope).toBe("read");
    expect(findMcpRoute("GET", "/api/v1/projects/")?.scope).toBe("read");
  });

  it("refuses other methods, sibling paths, case changes and encoded paths", () => {
    for (const [method, url] of [
      ["PUT", "/api/v1/projects"],
      ["DELETE", "/api/v1/projects"],
      ["GET", "/api/v1/projects/123"],
      ["GET", "/api/v1/projects/archive"],
      ["GET", "/API/V1/PROJECTS"],
      ["GET", "/api/v1/%70rojects"],
      ["GET", "/api/v1/projects/../tasks"],
      ["GET", "/secure/logout"],
    ]) {
      expect(findMcpRoute(method, url)).toBeNull();
    }
  });
});

describe("mcp tokens", () => {
  it("generates prefixed, unique, high-entropy tokens", () => {
    const a = generateToken(ACCESS_TOKEN_PREFIX);
    const b = generateToken(ACCESS_TOKEN_PREFIX);
    expect(a.startsWith(ACCESS_TOKEN_PREFIX)).toBe(true);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(ACCESS_TOKEN_PREFIX.length + 40);
  });

  it("hashes deterministically without exposing the token", () => {
    expect(hashToken("x")).toBe(hashToken("x"));
    expect(hashToken("x")).not.toBe(hashToken("y"));
    expect(hashToken("secret-token")).not.toContain("secret-token");
    expect(hashToken("x")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reads only well-formed bearer headers", () => {
    expect(readBearerToken("Bearer abc")).toBe("abc");
    expect(readBearerToken("bearer abc")).toBe("abc");
    for (const bad of [undefined, "", "Bearer", "Bearer a b", "Basic abc", "abc"]) {
      expect(readBearerToken(bad)).toBeNull();
    }
  });
});

describe("mcpBearerAuth rate-limit reservations", () => {
  const release = jest.fn();

  beforeEach(() => {
    jest.resetAllMocks();
    mockedDb.query.mockResolvedValue(createQueryResult([connection()]));
    mockedDeserialize.mockImplementation((_u, done) => done(null, businessUser));
    (checkRateLimit as jest.Mock).mockResolvedValue({ allowed: true, release });
  });

  const start = async () => {
    const req = createMockRequest({
      headers: { authorization: `Bearer ${TOKEN}` }, method: "GET", originalUrl: "/api/v1/projects", path: "/projects",
    });
    const res = createMockResponse();
    const listeners: Record<string, () => void> = {};
    res.on = (event: string, listener: () => void) => { listeners[event] = listener; };
    res.writableFinished = false;
    await mcpBearerAuth(req, res, jest.fn());
    return { res, listeners };
  };

  it("logs a disconnected call before releasing its slot", async () => {
    let logged: () => void = () => undefined;
    (recordToolCall as jest.Mock).mockReturnValue(new Promise<boolean>((resolve) => { logged = () => resolve(true); }));
    const { listeners } = await start();

    listeners.close();
    expect(recordToolCall).toHaveBeenCalledWith(expect.objectContaining({ result: "error", errorCode: "aborted" }));
    expect(release).not.toHaveBeenCalled();

    logged();
    await new Promise((resolve) => setImmediate(resolve));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("logs a completed call once, although finish and close both fire", async () => {
    (recordToolCall as jest.Mock).mockResolvedValue(true);
    const { res, listeners } = await start();

    res.writableFinished = true;
    listeners.finish();
    listeners.close();

    expect(recordToolCall).toHaveBeenCalledTimes(1);
    expect(recordToolCall).toHaveBeenCalledWith(expect.objectContaining({ result: "success" }));
  });

  it("keeps the slot when the call could not be logged", async () => {
    (recordToolCall as jest.Mock).mockResolvedValue(false);
    const { res, listeners } = await start();

    res.writableFinished = true;
    listeners.finish();
    await new Promise((resolve) => setImmediate(resolve));

    expect(recordToolCall).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });
});
