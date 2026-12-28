process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
process.env.FRONTEND_URL = "app.example.com";

import express from "express";
import { Server } from "http";
import { AddressInfo } from "net";
import { Pool } from "pg";
import db from "../config/db";
import { deserialize } from "../passport/deserialize";
import mcpRouter from "../mcp/mcp-router";
import { DAILY_LIMITS_BY_TIER, RATE_LIMITS } from "../mcp/config";
import { checkRateLimit } from "../mcp/rate-limit";
import { mcpBearerAuth } from "../middlewares/mcp-bearer-auth";
import { ACCESS_TOKEN_PREFIX } from "../mcp/tokens";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/paddle-utils");
jest.mock("../passport/deserialize", () => ({ deserialize: jest.fn() }));

interface Migration {
  up(builder: { sql(statement: string): void }): void;
}
const migration: Migration = require("../../database/pg-migrations/1796200000000_create_mcp_rate_reservations");
const integration = process.env.TEST_MCP_RATE_DATABASE_URL ? describe : describe.skip;

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const connection = {
  id: id(1), user_id: id(2), team_id: id(3), organization_id: id(4), scopes: ["read"], client_name: "Claude",
};
const user = { id: id(2), team_id: id(3), subscription_type: "PADDLE", plan_name: "Business Plan" };
const authorization = `Bearer ${ACCESS_TOKEN_PREFIX}abc123`;
const limit = RATE_LIMITS.perTokenPerMinute;

// Run only against a disposable database: the fixture schema has to be committed
// so that concurrent connections can see it. It is dropped afterwards.
integration("MCP rate limit under concurrent requests", () => {
  const schema = `mcp_rate_${process.pid}`;
  let pool: Pool;

  const count = async (table: string) => (await pool.query(`SELECT COUNT(*)::INT AS count FROM ${table}`)).rows[0].count;
  const until = async (done: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 500; attempt++) {
      if (await done()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("Timed out");
  };
  const breakAuditWrites = () => pool.query("ALTER TABLE mcp_tool_calls ADD CONSTRAINT audit_down CHECK (false) NOT VALID");

  const directCall = async () => {
    const req = createMockRequest({ headers: { authorization }, method: "GET", originalUrl: "/api/v1/projects", path: "/projects" });
    const res = createMockResponse();
    const listeners: Record<string, () => void> = {};
    res.on = (event: string, listener: () => void) => { listeners[event] = listener; };
    res.writableFinished = false;
    res.setHeader = jest.fn();
    const next = jest.fn();
    await mcpBearerAuth(req, res, next);
    return {
      admitted: next.mock.calls.length === 1,
      status: res.statusCode as number,
      finish: () => { res.writableFinished = true; listeners.finish(); },
      disconnect: () => listeners.close(),
    };
  };
  const burst = (size: number) => Promise.all(Array.from({ length: size }, directCall));

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.TEST_MCP_RATE_DATABASE_URL, options: `-c search_path=${schema}` });
    const statements: string[] = [];
    migration.up({ sql: statement => { statements.push(statement); } });
    await pool.query(`
      CREATE SCHEMA ${schema};
      CREATE TABLE organizations (id UUID PRIMARY KEY);
      CREATE TABLE mcp_connections (id UUID PRIMARY KEY);
      CREATE TABLE mcp_tool_calls (
        connection_id UUID, organization_id UUID, team_id UUID, user_id UUID, client_name TEXT, tool TEXT,
        scope TEXT, result TEXT, error_code TEXT, target_ids TEXT[], duration_ms INTEGER,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await pool.query(statements.join("\n").replace(/uuid_generate_v4\(\)/g, "gen_random_uuid()"));
    await pool.query("INSERT INTO organizations VALUES ($1)", [id(4)]);
    await pool.query("INSERT INTO mcp_connections VALUES ($1)", [id(1)]);
  });

  beforeEach(async () => {
    await pool.query("ALTER TABLE mcp_tool_calls DROP CONSTRAINT IF EXISTS audit_down");
    await pool.query("TRUNCATE mcp_tool_calls, mcp_rate_reservations");
    (db.pool.connect as jest.Mock).mockImplementation(() => pool.connect());
    (db.query as jest.Mock).mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes("JOIN mcp_oauth_clients")) return { rows: [connection] };
      if (sql.includes("UPDATE mcp_connections")) return { rows: [] };
      return pool.query(sql, values);
    });
    (deserialize as jest.Mock).mockImplementation((_u, done) => done(null, user));
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });

  it("admits no more than the limit from one burst", async () => {
    const calls = await burst(limit + 15);

    expect(calls.filter(call => call.admitted)).toHaveLength(limit);
    expect(calls.filter(call => call.status === 429)).toHaveLength(15);
  });

  it("moves the count to the audit log once calls are logged", async () => {
    const calls = await burst(limit);
    calls.forEach(call => call.finish());
    await until(async () => (await count("mcp_rate_reservations")) === 0);

    expect(await count("mcp_tool_calls WHERE result = 'success'")).toBe(limit);
    expect((await directCall()).admitted).toBe(false);
  });

  it("keeps the slots taken when the audit writes fail", async () => {
    const calls = await burst(limit);
    await breakAuditWrites();
    const settled = (db.query as jest.Mock).mock.results.length;
    calls.forEach(call => call.finish());
    await Promise.allSettled((db.query as jest.Mock).mock.results.slice(settled).map(result => result.value));
    // Gives a wrongly issued release time to reach the database.
    await new Promise(resolve => setTimeout(resolve, 200));

    expect(await count("mcp_tool_calls WHERE result = 'success'")).toBe(0);
    expect(await count("mcp_rate_reservations")).toBe(limit);
    expect((await directCall()).admitted).toBe(false);
  });

  const settle = async (act: () => void) => {
    const before = (db.query as jest.Mock).mock.results.length;
    act();
    await Promise.allSettled((db.query as jest.Mock).mock.results.slice(before).map(result => result.value));
    // Gives releases, which follow the audit writes, time to reach the database.
    await new Promise(resolve => setTimeout(resolve, 200));
  };
  const { perWorkspacePerDay } = RATE_LIMITS;
  afterEach(() => { RATE_LIMITS.perWorkspacePerDay = perWorkspacePerDay; });
  const age = (interval: string) => pool.query(`UPDATE mcp_rate_reservations SET created_at = NOW() - INTERVAL '${interval}'`);

  it("counts disconnected calls once when their audit writes succeed", async () => {
    const calls = await burst(limit);
    await settle(() => calls.forEach(call => call.disconnect()));

    expect(await count("mcp_tool_calls WHERE error_code = 'aborted'")).toBe(limit);
    expect(await count("mcp_rate_reservations")).toBe(0);
    expect((await directCall()).admitted).toBe(false);
  });

  it("keeps the slots of disconnected calls when the audit writes fail", async () => {
    const calls = await burst(limit);
    await breakAuditWrites();
    await settle(() => calls.forEach(call => call.disconnect()));

    expect(await count("mcp_rate_reservations")).toBe(limit);
    expect((await directCall()).admitted).toBe(false);
  });

  it("holds unlogged calls against the daily limit for a day", async () => {
    RATE_LIMITS.perWorkspacePerDay = limit;
    const calls = await burst(limit);
    await breakAuditWrites();
    await settle(() => calls.forEach(call => call.finish()));

    await age("2 minutes");
    expect((await directCall()).status).toBe(429);
    await age("25 hours");
    expect((await directCall()).admitted).toBe(true);
    expect(await count("mcp_rate_reservations")).toBe(1);
  });

  describe("through /mcp", () => {
    let server: Server;
    let url: string;
    let gate: Promise<void> | undefined;
    let waiting = 0;

    beforeAll(done => {
      const app = express();
      app.use(express.json());
      app.use("/mcp", mcpRouter);
      // The tools' own API requests wait here, then find nothing.
      app.use("/api", async (_req, res) => {
        waiting++;
        await gate;
        res.status(404).json({});
      });
      server = app.listen(0, "127.0.0.1", () => {
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
        done();
      });
    });
    afterAll(done => { server.close(done); });

    beforeEach(() => { gate = undefined; waiting = 0; });

    const send = (signal?: AbortSignal) =>
      fetch(url, {
        method: "POST",
        signal,
        headers: { authorization, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_projects", arguments: {} } }),
      });
    const toolCall = async () => {
      const response = await send();
      await response.text();
      return response.status;
    };

    it("releases the slot of a logged tool call", async () => {
      expect(await toolCall()).toBe(200);
      await until(async () => (await count("mcp_rate_reservations")) === 0);

      expect(await count("mcp_tool_calls")).toBe(1);
    });

    it("keeps the slot of a tool call that could not be logged", async () => {
      await breakAuditWrites();

      expect(await toolCall()).toBe(200);
      await new Promise(resolve => setTimeout(resolve, 200));

      expect(await count("mcp_tool_calls")).toBe(0);
      expect(await count("mcp_rate_reservations")).toBe(1);
    });

    // Disconnects every client while its tool is still running, then lets the tools finish.
    const abandon = async (size: number) => {
      let open: () => void = () => undefined;
      gate = new Promise<void>(resolve => { open = resolve; });
      const clients = Array.from({ length: size }, () => new AbortController());
      const requests = clients.map(client => send(client.signal).catch(() => undefined));
      await until(async () => waiting >= size);
      clients.forEach(client => client.abort());
      await Promise.all(requests);
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(await count("mcp_rate_reservations")).toBe(size);
      open();
    };

    it("releases disconnected tool calls once they are logged", async () => {
      await abandon(10);
      await until(async () => (await count("mcp_rate_reservations")) === 0);

      expect(await count("mcp_tool_calls")).toBe(10);
    });

    it("keeps the slots of disconnected tool calls that could not be logged", async () => {
      await breakAuditWrites();
      await abandon(10);
      await new Promise(resolve => setTimeout(resolve, 300));

      expect(await count("mcp_tool_calls")).toBe(0);
      expect(await count("mcp_rate_reservations")).toBe(10);
    });
  });
});

describe("tiered daily MCP rate limits", () => {
  const mockClient = { query: jest.fn(), release: jest.fn() };
  const setCount = (perDay: number) =>
    mockClient.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("INSERT INTO mcp_rate_reservations")
        ? [{ id: "res-1" }]
        : [{ per_minute: 0, writes_per_minute: 0, per_day: perDay, minute_retry: null, write_retry: null, day_retry: 120 }],
    }));

  beforeEach(() => {
    jest.resetAllMocks();
    (db.pool.connect as jest.Mock).mockResolvedValue(mockClient);
    (db.query as jest.Mock).mockResolvedValue({ rows: [] });
  });

  it.each([
    ["free", 200],
    ["pro", 1000],
    ["business", 2000],
  ] as const)("enforces %s tier daily limit of %i calls", async (planTier, expectedLimit) => {
    expect(DAILY_LIMITS_BY_TIER[planTier]).toBe(expectedLimit);
    const auth = {
      connectionId: id(1),
      userId: id(2),
      teamId: id(3),
      organizationId: id(4),
      scopes: ["read" as const],
      clientName: "Claude",
      planTier,
    };

    setCount(expectedLimit - 1);
    const allowed = await checkRateLimit(auth, "read");
    expect(allowed.allowed).toBe(true);
    if (allowed.allowed) allowed.release();

    setCount(expectedLimit);
    const refused = await checkRateLimit(auth, "read");
    expect(refused).toMatchObject({
      allowed: false,
      retryAfterSeconds: 120,
      message: expect.stringContaining(String(expectedLimit)),
    });
  });
});
