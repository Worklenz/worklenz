process.env.FRONTEND_URL = "app.example.com";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), isLocalServer: () => false }));
jest.mock("../mcp/audit", () => ({ recordToolCall: jest.fn() }));

import db from "../config/db";
import { recordToolCall } from "../mcp/audit";
import { ApiError, createApiClient } from "../mcp/api-client";
import { MCP_LOOPBACK_HEADER, getInternalApiUrl, getLoopbackSecret, isMcpLoopbackRequest } from "../mcp/config";
import { checkRateLimit } from "../mcp/rate-limit";
import { PlanRequiredError, runTool } from "../mcp/tools/runner";
import { listProjects } from "../mcp/tools/list-projects";
import { IToolContext, IToolDefinition, ToolInputError } from "../mcp/tools/types";
import { TOOLS, TOOL_SCOPES } from "../mcp/tools";
import { findMcpRoute } from "../mcp/route-allowlist";
import { IMcpAuth } from "../mcp/types";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedRecord = recordToolCall as jest.Mock;

const auth = (overrides: Partial<IMcpAuth> = {}): IMcpAuth => ({
  connectionId: "c-1", userId: "u-1", teamId: "t-1", organizationId: "o-1", scopes: ["read"], clientName: "Claude", ...overrides,
});

describe("internal loopback", () => {
  it("recognises only this process's secret, whatever the header casing or length", () => {
    expect(isMcpLoopbackRequest({ [MCP_LOOPBACK_HEADER]: getLoopbackSecret() })).toBe(true);
    for (const value of ["guess", "", getLoopbackSecret() + "x", getLoopbackSecret().slice(1), undefined, ["a"], 5]) {
      expect(isMcpLoopbackRequest({ [MCP_LOOPBACK_HEADER]: value })).toBe(false);
    }
    expect(isMcpLoopbackRequest({})).toBe(false);
  });

  it("targets the port the request arrived on unless overridden", () => {
    delete process.env.MCP_INTERNAL_API_URL;
    expect(getInternalApiUrl(4567)).toBe("http://127.0.0.1:4567");
    process.env.MCP_INTERNAL_API_URL = "http://internal:9000";
    expect(getInternalApiUrl(4567)).toBe("http://internal:9000");
    delete process.env.MCP_INTERNAL_API_URL;
  });
});

describe("createApiClient", () => {
  const respond = (status: number, payload: unknown) =>
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: status < 400, status, text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload)) } as Response);

  afterEach(() => jest.restoreAllMocks());

  it("sends the token and loopback secret only to the given base URL, with query parameters", async () => {
    const spy = respond(200, { done: true, body: { ok: 1 } });
    const result = await createApiClient("wlz_at_t", "http://127.0.0.1:3000").get("/api/v1/projects", { size: 5, search: undefined, empty: "" });
    expect(result).toEqual({ ok: 1 });

    const [url, init] = spy.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe("http://127.0.0.1:3000/api/v1/projects?size=5");
    expect(init.headers).toMatchObject({ Authorization: "Bearer wlz_at_t", [MCP_LOOPBACK_HEADER]: getLoopbackSecret() });
    expect(init.redirect).toBe("error");
  });

  it("refuses paths outside /api/v1/ so a tool can never target another address", async () => {
    const spy = respond(200, { done: true, body: {} });
    const api = createApiClient("t", "http://127.0.0.1:3000");
    for (const path of ["/secure/logout", "//evil.example.com/api/v1/x", "http://evil.example.com/api/v1/x", "api/v1/x"]) {
      await expect(api.get(path)).rejects.toThrow();
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("maps failures to ApiError with the API's message", async () => {
    const api = createApiClient("t", "http://127.0.0.1:3000");
    respond(403, { done: false, message: "No access" });
    await expect(api.get("/api/v1/x")).rejects.toMatchObject({ status: 403, message: "No access" });
    respond(200, { done: false, message: "Not allowed" });
    await expect(api.get("/api/v1/x")).rejects.toBeInstanceOf(ApiError);
    respond(500, "<html>boom</html>");
    await expect(api.get("/api/v1/x")).rejects.toMatchObject({ status: 500 });
  });

  it("reports unreachable servers and oversized responses without leaking details", async () => {
    const api = createApiClient("t", "http://127.0.0.1:3000");
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED 10.0.0.5:3000"));
    await expect(api.get("/api/v1/x")).rejects.toMatchObject({ status: 502, message: "Could not reach Worklenz.", mayHaveCommitted: false });
    await expect(api.post("/api/v1/x", {})).rejects.toMatchObject({ mayHaveCommitted: true });
    jest.spyOn(global, "fetch").mockResolvedValue({ ok: true, status: 200, text: () => Promise.reject(new Error("socket reset")) } as unknown as Response);
    await expect(api.post("/api/v1/x", {})).rejects.toMatchObject({ status: 502, mayHaveCommitted: true });
    respond(200, "x".repeat(5_000_001));
    await expect(api.get("/api/v1/x")).rejects.toMatchObject({ status: 502 });
  });
});

describe("checkRateLimit", () => {
  const mockClient = { query: jest.fn(), release: jest.fn() };
  const counts = (row: Record<string, number | null>) =>
    mockClient.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("INSERT INTO mcp_rate_reservations")
        ? [{ id: "res-1" }]
        : [{ per_minute: 0, writes_per_minute: 0, per_day: 0, minute_retry: null, write_retry: null, day_retry: null, ...row }],
    }));
  const statements = () => mockClient.query.mock.calls.map((call) => String(call[0]));

  beforeEach(() => {
    jest.resetAllMocks();
    (mockedDb.pool.connect as jest.Mock).mockResolvedValue(mockClient);
    mockedDb.query.mockResolvedValue({ rows: [] } as never);
  });

  // Checks and then releases the reservation, as a finished request does.
  const check = async (...args: Parameters<typeof checkRateLimit>) => {
    const result = await checkRateLimit(...args);
    if (result.allowed) result.release();
    return result;
  };

  it("locks the workspace, then counts and reserves in one transaction", async () => {
    counts({});
    const result = await checkRateLimit(auth(), "write", 3);
    const sql = statements();
    expect(sql[0]).toBe("BEGIN");
    expect(sql[1]).toContain("pg_advisory_xact_lock");
    expect(sql[3]).toContain("mcp_rate_reservations");
    expect(sql[4]).toContain("INSERT INTO mcp_rate_reservations");
    expect(sql[5]).toBe("COMMIT");
    expect(mockClient.release).toHaveBeenCalledTimes(1);

    if (result.allowed) {
      result.release();
      result.release();
    }
    expect(mockedDb.query).toHaveBeenCalledTimes(1);
    expect(mockedDb.query.mock.calls[0][1]).toEqual(["res-1"]);
  });

  it("reserves nothing for a refused call", async () => {
    counts({ per_minute: 120 });
    await checkRateLimit(auth(), "read");
    expect(statements().some((sql) => sql.includes("INSERT"))).toBe(false);
  });

  it("rolls back and returns the connection when counting fails", async () => {
    mockClient.query.mockImplementation(async (sql: string) => {
      if (sql.includes("WITH usage")) throw new Error("db down");
      return { rows: [] };
    });
    await expect(checkRateLimit(auth(), "read")).rejects.toThrow("db down");
    expect(statements()).toContain("ROLLBACK");
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it("allows calls under every limit", async () => {
    counts({ per_minute: 119, writes_per_minute: 59, per_day: 1999 });
    expect(await check(auth(), "write")).toMatchObject({ allowed: true });
  });

  it("blocks at 120 calls a minute with the time until a slot frees up", async () => {
    counts({ per_minute: 120, minute_retry: 17 });
    expect(await check(auth(), "read")).toMatchObject({ allowed: false, retryAfterSeconds: 17 });
  });

  it("blocks writes at 60 a minute while reads continue", async () => {
    counts({ per_minute: 65, writes_per_minute: 60, write_retry: 9 });
    expect(await check(auth(), "write")).toMatchObject({ allowed: false, retryAfterSeconds: 9 });
    expect(await check(auth(), "read")).toMatchObject({ allowed: true });
  });

  it("blocks the whole workspace at 2,000 calls a day", async () => {
    counts({ per_day: 2000, day_retry: 3600 });
    expect(await check(auth(), "read")).toMatchObject({ allowed: false, retryAfterSeconds: 3600, message: expect.stringContaining("daily limit") });
  });

  it("counts every call in a batch, so batching cannot get past the limits", async () => {
    counts({ per_minute: 115, writes_per_minute: 55 });
    expect(await check(auth(), "read", 5)).toMatchObject({ allowed: true });
    expect(await check(auth(), "read", 6)).toMatchObject({ allowed: false });
    expect(await check(auth(), "write", 5)).toMatchObject({ allowed: true });
    expect(await check(auth(), "write", 6)).toMatchObject({ allowed: false });

    counts({ per_day: 1995 });
    expect(await check(auth(), "read", 6)).toMatchObject({ allowed: false, message: expect.stringContaining("daily limit") });
  });

  it("never reports a retry time below one second and ignores its own rate-limited rows", async () => {
    counts({ per_minute: 120, minute_retry: -4 });
    expect(await check(auth(), "read")).toMatchObject({ retryAfterSeconds: 1 });
    expect(statements().join()).toContain("result <> 'rate_limited'");
  });
});

describe("runTool", () => {
  const tool = (run: IToolDefinition["run"], scope: "read" | "write" = "read") =>
    ({ name: "demo", scope, title: "Demo", description: "d", inputSchema: {}, run }) as IToolDefinition;
  const ctx = (a: IMcpAuth = auth()): IToolContext => ({ auth: a, api: { get: jest.fn() } });

  beforeEach(() => jest.resetAllMocks());

  it("returns compact JSON and records a success with target ids", async () => {
    const result = await runTool(tool(async () => ({ data: { a: 1 }, targetIds: ["p1"] })), ctx(), {});
    expect(result).toEqual({ content: [{ type: "text", text: '{"a":1}' }] });
    expect(mockedRecord).toHaveBeenCalledWith(expect.objectContaining({ tool: "demo", scope: "read", result: "success", targetIds: ["p1"] }));
  });

  it("refuses a write tool on a read-only connection without running it", async () => {
    const run = jest.fn();
    const result = await runTool(tool(run, "write"), ctx(auth({ scopes: ["read"] })), {});
    expect(run).not.toHaveBeenCalled();
    expect(result).toMatchObject({ isError: true });
    expect((result.content[0] as { text: string }).text).toMatch(/read-only/);
    expect(mockedRecord).toHaveBeenCalledWith(expect.objectContaining({ result: "denied", errorCode: "insufficient_scope" }));
  });

  it.each([
    [new ToolInputError("Bad cursor."), "Bad cursor.", "invalid_input", "error"],
    [new PlanRequiredError("Project budgets require a Business plan."), "Project budgets require a Business plan.", "plan_required", "denied"],
    [new ApiError(404, "x"), "Not found, or you don't have access.", "not_found", "error"],
    [new ApiError(403, "This feature requires a Business plan"), "This feature requires a Business plan", "plan_required", "denied"],
    [new ApiError(403, "secret detail"), "You don't have permission to do that in Worklenz.", "forbidden", "denied"],
    [new ApiError(401, "x"), "Your Worklenz connection is no longer valid. Reconnect it from your AI client.", "unauthorized", "error"],
    [new ApiError(504, "x"), "Worklenz could not be reached right now. Try again in a moment.", "unavailable", "error"],
    [new Error("SQL: relation foo does not exist"), "Something went wrong in Worklenz. Try again in a moment.", "server_error", "error"],
  ])("turns %p into a plain message and an audit record", async (error, message, code, result) => {
    const outcome = await runTool(tool(async () => { throw error; }), ctx(), {});
    expect(outcome).toEqual({ content: [{ type: "text", text: message }], isError: true });
    expect(mockedRecord).toHaveBeenCalledWith(expect.objectContaining({ result, errorCode: code }));
  });
});

describe("list_projects", () => {
  const run = (api: { get: jest.Mock }, args: Record<string, unknown> = {}) =>
    listProjects.run({ auth: auth(), api } as IToolContext, args as never);

  const row = (n: number) => ({ id: `p${n}`, name: `Project ${n}`, status: "In Progress", client_name: null, project_owner: "Sam" });

  it("returns only concise fields with a link, and a cursor while more remain", async () => {
    const api = { get: jest.fn().mockResolvedValue({ total: "60", data: [row(1), row(2)] }) };
    const { data, targetIds } = (await run(api, { limit: 2 })) as { data: Record<string, unknown>; targetIds: string[] };

    expect(api.get).toHaveBeenCalledWith("/api/v1/projects", expect.objectContaining({ size: 2, index: 1 }));
    expect(data.projects).toEqual([
      { id: "p1", name: "Project 1", client: null, status: "In Progress", owner: "Sam", link: "https://app.example.com/worklenz/projects/p1" },
      { id: "p2", name: "Project 2", client: null, status: "In Progress", owner: "Sam", link: "https://app.example.com/worklenz/projects/p2" },
    ]);
    expect(data.total).toBe(60);
    expect(targetIds).toEqual(["p1", "p2"]);

    const next = JSON.parse(Buffer.from(data.next_cursor as string, "base64url").toString());
    expect(next).toEqual({ p: 2, s: 2 });
  });

  it("stops offering a cursor on the last page and defaults to 25 per page", async () => {
    const api = { get: jest.fn().mockResolvedValue({ total: 3, data: [row(1)] }) };
    const { data } = (await run(api)) as { data: Record<string, unknown> };
    expect(data.next_cursor).toBeUndefined();
    expect(api.get).toHaveBeenCalledWith("/api/v1/projects", expect.objectContaining({ size: 25 }));
  });

  it("reads the page from a cursor and rejects tampered ones", async () => {
    const api = { get: jest.fn().mockResolvedValue({ total: 100, data: [] }) };
    await run(api, { limit: 10, cursor: Buffer.from(JSON.stringify({ p: 4 })).toString("base64url") });
    expect(api.get).toHaveBeenCalledWith("/api/v1/projects", expect.objectContaining({ index: 4 }));

    for (const cursor of ["garbage", Buffer.from('{"p":0}').toString("base64url"), Buffer.from('{"p":"2"}').toString("base64url"), Buffer.from('{"p":99999}').toString("base64url")]) {
      await expect(run(api, { cursor })).rejects.toBeInstanceOf(ToolInputError);
    }
  });

  it("resolves a status name case-insensitively and lists valid names when it is unknown", async () => {
    const statuses = [{ id: "s1", name: "In Progress" }, { id: "s2", name: "Completed" }];
    const api = { get: jest.fn().mockImplementation(async (path: string) => (path.includes("statuses") ? statuses : { total: 0, data: [] })) };

    await run(api, { status: "in progress" });
    expect(api.get).toHaveBeenLastCalledWith("/api/v1/projects", expect.objectContaining({ statuses: "s1" }));

    await expect(run(api, { status: "Done" })).rejects.toThrow('Unknown status "Done". Valid statuses: In Progress, Completed.');
  });

  it("resolves client names to ids and explains when none match, without listing projects", async () => {
    const api = { get: jest.fn().mockImplementation(async (path: string) => (path.includes("clients") ? { data: [{ id: "c1" }, { id: "c2" }] } : { total: 0, data: [] })) };
    await run(api, { client: "acme" });
    expect(api.get).toHaveBeenCalledWith("/api/v1/clients", { search: "acme", size: 100, index: 1 });
    expect(api.get).toHaveBeenLastCalledWith("/api/v1/projects", expect.objectContaining({ clients: "c1 c2" }));

    api.get.mockClear();
    api.get.mockResolvedValueOnce({ data: [] });
    const { data } = (await run(api, { client: "nobody" })) as { data: { note: string } };
    expect(data.note).toContain('No client matches "nobody"');
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});

describe("tool registry and allowlist", () => {
  it("registers all tools with correct scopes", () => {
    const names = TOOLS.map((t) => t.name);
    const expectedRead = [
      "list_projects",
      "get_project",
      "list_project_members",
      "list_project_tasks",
      "get_my_tasks",
      "search_tasks",
      "get_task",
      "list_subtasks",
      "list_phases",
      "get_my_time",
      "list_time_logs",
      "get_project_budget",
      "get_my_notifications",
      "get_my_todos",
    ];
    const expectedWrite = [
      "create_project",
      "create_task",
      "update_task",
      "update_task_status",
      "delete_task",
      "create_phase",
      "update_phase",
      "delete_phase",
      "manage_sprint",
      "log_time",
      "add_comment",
      "manage_todo",
    ];
    for (const name of expectedRead) {
      expect(names).toContain(name);
      expect(TOOL_SCOPES[name]).toBe("read");
    }
    for (const name of expectedWrite) {
      expect(names).toContain(name);
      expect(TOOL_SCOPES[name]).toBe("write");
    }
    // TOOL_SCOPES must stay in sync with TOOLS
    expect(Object.keys(TOOL_SCOPES).sort()).toEqual(names.slice().sort());
  });

  it("allows exactly the endpoints the tools use plus the MCP endpoint", () => {
    // Read routes
    for (const [method, url] of [
      ["POST",   "/mcp"],
      ["GET",    "/mcp"],
      ["DELETE", "/mcp"],
      ["GET",    "/api/v1/projects?size=1"],
      ["GET",    "/api/v1/project-statuses"],
      ["GET",    "/api/v1/clients?search=a"],
      ["GET",    "/api/v1/projects/00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/projects/overview/00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/project-members/00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/tasks/list/v2/00000000-0000-0000-0000-000000000001?group=status"],
      ["GET",    "/api/v1/home/tasks?current_tab=all"],
      ["GET",    "/api/v1/tasks/quick-search?search=foo"],
      ["GET",    "/api/v1/tasks/info?task_id=00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/sub-tasks/00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/task-comments/00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/task-phases?id=00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/task-time-log/my-summary"],
      ["GET",    "/api/v1/task-time-log/my-time-log-entries"],
      ["GET",    "/api/v1/task-time-log/task/00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/statuses?project=00000000-0000-0000-0000-000000000001"],
      ["GET",    "/api/v1/task-priorities"],
      ["GET",    "/api/v1/notifications?filter=Unread"],
      ["GET",    "/api/v1/todo-list"],
      ["GET",    "/api/v1/project-finance/project/00000000-0000-0000-0000-000000000001/tasks"],
    ]) {
      expect(findMcpRoute(method, url)?.scope).toBe("read");
    }
    expect(findMcpRoute("GET", "/api/v1/project-finance/project/00000000-0000-0000-0000-000000000001/tasks")?.feature).toBe("finance_module");
    expect(findMcpRoute("GET", "/api/v1/task-phases?id=00000000-0000-0000-0000-000000000001")?.feature).toBeUndefined();
    expect(findMcpRoute("GET", "/api/v1/task-time-log/my-summary")?.feature).toBeUndefined();
    // Write routes
    for (const [method, url] of [
      ["POST", "/api/v1/projects"],
      ["POST", "/api/v1/tasks"],
      ["PUT",  "/api/v1/tasks/00000000-0000-0000-0000-000000000001"],
      ["PUT",  "/api/v1/tasks/00000000-0000-0000-0000-000000000001/group"],
      ["PUT",  "/api/v1/tasks/status/00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002"],
      ["DELETE", "/api/v1/tasks/00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/v1/task-phases?id=00000000-0000-0000-0000-000000000001"],
      ["PUT",  "/api/v1/task-phases/00000000-0000-0000-0000-000000000002?id=00000000-0000-0000-0000-000000000001"],
      ["DELETE", "/api/v1/task-phases/00000000-0000-0000-0000-000000000002?id=00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/v1/task-phases/00000000-0000-0000-0000-000000000002/start?id=00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/v1/task-phases/00000000-0000-0000-0000-000000000002/complete?id=00000000-0000-0000-0000-000000000001"],
      ["POST", "/api/v1/task-time-log"],
      ["POST", "/api/v1/task-comments"],
      ["POST", "/api/v1/todo-list"],
      ["PUT",  "/api/v1/todo-list/status/00000000-0000-0000-0000-000000000001"],
    ]) {
      expect(findMcpRoute(method, url)?.scope).toBe("write");
    }
    // Blocked routes
    for (const [method, url] of [
      ["POST",  "/api/v1/clients"],
      ["GET",   "/api/v1/clients/123"],
      ["GET",   "/api/v1/clients/portal/requests"],
      ["PUT",   "/api/v1/projects"],
      ["DELETE","/api/v1/projects/00000000-0000-0000-0000-000000000001"],
      ["GET",   "/mcp/extra"],
      ["POST",  "/api/v1/mcp/oauth/authorize/approve"],
      ["GET",   "/api/v1/mcp/connections"],
      ["DELETE","/api/v1/mcp/connections/00000000-0000-0000-0000-000000000001"],
      ["DELETE","/api/v1/tasks"],
      ["DELETE","/api/v1/task-time-log/00000000-0000-0000-0000-000000000001"],
      ["GET",   "/api/v1/tasks"],
    ]) {
      expect(findMcpRoute(method, url)).toBeNull();
    }
  });
});
