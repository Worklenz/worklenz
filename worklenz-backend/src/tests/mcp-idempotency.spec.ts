process.env.FRONTEND_URL = "app.example.com";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), isLocalServer: () => false }));
jest.mock("../mcp/audit", () => ({ recordToolCall: jest.fn() }));

import db from "../config/db";
import { ApiError } from "../mcp/api-client";
import { hashIdempotencyArgs, runWithIdempotency } from "../mcp/idempotency";
import { runTool } from "../mcp/tools/runner";
import { IToolContext, IToolDefinition, ToolInputError } from "../mcp/tools/types";
import { IMcpAuth } from "../mcp/types";

const mockedDb = db as jest.Mocked<typeof db>;

const auth = (scopes: IMcpAuth["scopes"] = ["read", "write"]): IMcpAuth => ({
  connectionId: "c-1",
  userId: "u-1",
  teamId: "t-1",
  organizationId: "o-1",
  scopes,
  clientName: "Claude",
});

describe("idempotency", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedDb.query.mockResolvedValue({ rows: [] } as never);
  });

  it("canonicalizes argument order when hashing", () => {
    expect(hashIdempotencyArgs({ a: 1, b: 2 })).toBe(hashIdempotencyArgs({ b: 2, a: 1 }));
    expect(hashIdempotencyArgs({ a: 1, b: 2 })).not.toBe(hashIdempotencyArgs({ a: 1, b: 3 }));
  });

  it("executes once, stores the response, and replays the cached response on retry", async () => {
    const execute = jest.fn().mockResolvedValue({ data: { id: "task-1" }, targetIds: ["task-1"] });

    // First call: prune (fire-and-forget), insert claims row, update stores response
    mockedDb.query
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [{ id: "idem-1" }] } as never)
      .mockResolvedValueOnce({ rows: [] } as never);

    const first = await runWithIdempotency("u-1", "create_task", "key-1", { project_id: "p1", name: "Task" }, execute);
    expect(first).toEqual({ outcome: { data: { id: "task-1" }, targetIds: ["task-1"] }, replayed: false });
    expect(execute).toHaveBeenCalledTimes(1);

    // Retry with same args: prune, insert conflicts (empty), select returns stored response
    const reqHash = hashIdempotencyArgs({ project_id: "p1", name: "Task" });
    mockedDb.query
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({
        rows: [{ request_hash: reqHash, response: { __v: 1, data: { id: "task-1" }, targetIds: ["task-1"] } }],
      } as never);

    const retry = await runWithIdempotency("u-1", "create_task", "key-1", { name: "Task", project_id: "p1" }, execute);
    expect(retry).toEqual({ outcome: { data: { id: "task-1" }, targetIds: ["task-1"] }, replayed: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("retains the claim when execution fails with a timeout or transport error that may have committed", async () => {
    mockedDb.query
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [{ id: "idem-1" }] } as never)
      .mockResolvedValueOnce({ rows: [] } as never);

    await expect(
      runWithIdempotency("u-1", "create_task", "key-1", { name: "Task" }, async () => {
        throw new ApiError(504, "Worklenz took too long to respond.", true);
      })
    ).rejects.toThrow("Worklenz took too long to respond.");

    expect(mockedDb.query).toHaveBeenLastCalledWith(
      expect.stringContaining("UPDATE mcp_idempotency_keys SET response"),
      ["idem-1", expect.stringContaining('"__uncertain":true')]
    );
  });

  it("rejects reusing an idempotency_key with different arguments", async () => {
    const reqHash = hashIdempotencyArgs({ project_id: "p1", name: "First" });
    mockedDb.query
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [{ request_hash: reqHash, response: { id: "task-1" } }] } as never);

    await expect(
      runWithIdempotency("u-1", "create_task", "key-1", { project_id: "p1", name: "Second" }, jest.fn())
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("releases the key if execution fails so transient errors can be retried", async () => {
    mockedDb.query
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [{ id: "idem-1" }] } as never)
      .mockResolvedValueOnce({ rows: [] } as never);

    await expect(
      runWithIdempotency("u-1", "create_task", "key-1", { name: "Task" }, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    expect(mockedDb.query).toHaveBeenLastCalledWith(
      expect.stringContaining("DELETE FROM mcp_idempotency_keys WHERE id = $1"),
      ["idem-1"]
    );
  });

  it("wires idempotency_key through runTool for write tools", async () => {
    const tool = {
      name: "create_task",
      scope: "write",
      title: "Create task",
      description: "d",
      inputSchema: {},
      run: jest.fn().mockResolvedValue({ data: { id: "t-1" }, targetIds: ["t-1"] }),
    } as unknown as IToolDefinition;
    const ctx = { auth: auth(), api: {} } as IToolContext;

    const reqHash = hashIdempotencyArgs({ project_id: "p1", name: "A" });
    mockedDb.query
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [{ request_hash: reqHash, response: { id: "t-1" } }] } as never);

    const res = await runTool(tool, ctx, { project_id: "p1", name: "A", idempotency_key: "req-1" });
    expect(res).toEqual({ content: [{ type: "text", text: '{"id":"t-1"}' }] });
    expect(tool.run).not.toHaveBeenCalled();
  });
});

describe("idempotency when the result cannot be saved", () => {
  const hash = hashIdempotencyArgs({ name: "Task" });

  beforeEach(() => jest.resetAllMocks());

  it("answers a same-key retry from memory after every save attempt failed", async () => {
    mockedDb.query.mockImplementation((async (sql: string) => {
      if (sql.includes("INSERT INTO")) return { rows: [{ id: "idem-lost" }] };
      if (sql.startsWith("UPDATE")) throw new Error("db down");
      return { rows: [] };
    }) as never);
    const execute = jest.fn().mockResolvedValue({ data: { id: "task-1" }, targetIds: ["task-1"] });
    await runWithIdempotency("u-1", "create_task", "key-lost", { name: "Task" }, execute);

    mockedDb.query.mockImplementation((async (sql: string) =>
      sql.includes("SELECT id, request_hash")
        ? { rows: [{ id: "idem-lost", request_hash: hash, response: null }] }
        : { rows: [] }) as never);
    const retry = await runWithIdempotency("u-1", "create_task", "key-lost", { name: "Task" }, execute);

    expect(retry).toEqual({ outcome: { data: { id: "task-1" }, targetIds: ["task-1"] }, replayed: true });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("tells the caller to verify when an old claim has no saved result", async () => {
    mockedDb.query.mockImplementation((async (sql: string) =>
      sql.includes("SELECT id, request_hash")
        ? { rows: [{ id: "idem-old", request_hash: hash, response: null, is_stale: true }] }
        : { rows: [] }) as never);

    await expect(
      runWithIdempotency("u-1", "create_task", "key-old", { name: "Task" }, jest.fn())
    ).rejects.toThrow(/may have already succeeded/);
  });
});
