import db from "../config/db";
import { log_error } from "../shared/utils";
import {
  ACQUIRE_LOCK_SQL,
  ADVISORY_LOCK_KEY,
  DEFAULT_BATCH_SIZE,
  DEFAULT_RETENTION_DAYS,
  DELETE_EXPIRED_MCP_TOOL_CALLS_SQL,
  DELETE_STALE_RATE_RESERVATIONS_SQL,
  MAX_BATCHES_PER_SWEEP,
  RELEASE_LOCK_SQL,
  getBatchSize,
  getRetentionDays,
  parsePositiveInt,
  runMcpToolCallsCleanup,
} from "../cron_jobs/mcp-tool-calls-cleanup-job";

jest.mock("../config/db", () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
}));

jest.mock("../shared/utils", () => ({
  log_error: jest.fn(),
}));

interface MockClientOptions {
  acquired?: boolean;
  batchCounts?: Array<number | undefined>;
  deleteError?: Error;
  reservationCount?: number | undefined;
  reservationError?: Error;
  unlockError?: Error;
}

const createMockClient = (options: MockClientOptions = {}) => {
  let batchIndex = 0;
  const query = jest.fn().mockImplementation((sql: string) => {
    if (sql === ACQUIRE_LOCK_SQL) {
      return Promise.resolve({ rows: [{ acquired: options.acquired ?? true }] });
    }
    if (sql === DELETE_EXPIRED_MCP_TOOL_CALLS_SQL) {
      if (options.deleteError) return Promise.reject(options.deleteError);
      const counts = options.batchCounts ?? [0];
      const rowCount = batchIndex < counts.length ? counts[batchIndex] : 0;
      batchIndex += 1;
      return Promise.resolve({ rowCount });
    }
    if (sql === DELETE_STALE_RATE_RESERVATIONS_SQL) {
      if (options.reservationError) return Promise.reject(options.reservationError);
      return Promise.resolve({ rowCount: options.reservationCount ?? 0 });
    }
    if (sql === RELEASE_LOCK_SQL) {
      if (options.unlockError) return Promise.reject(options.unlockError);
      return Promise.resolve({ rows: [] });
    }
    return Promise.resolve({ rows: [] });
  });
  const client = { query, release: jest.fn() };
  (db.pool.connect as jest.Mock).mockResolvedValue(client);
  return client;
};

describe("mcp-tool-calls-cleanup-job config parsing", () => {
  const originalRetention = process.env.MCP_TOOL_CALLS_RETENTION_DAYS;
  const originalBatchSize = process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE;

  afterEach(() => {
    if (originalRetention === undefined) delete process.env.MCP_TOOL_CALLS_RETENTION_DAYS;
    else process.env.MCP_TOOL_CALLS_RETENTION_DAYS = originalRetention;

    if (originalBatchSize === undefined) delete process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE;
    else process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE = originalBatchSize;
  });

  it("uses defaults when env vars are unset or invalid", () => {
    delete process.env.MCP_TOOL_CALLS_RETENTION_DAYS;
    delete process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE;
    expect(getRetentionDays()).toBe(DEFAULT_RETENTION_DAYS);
    expect(getBatchSize()).toBe(DEFAULT_BATCH_SIZE);

    for (const badValue of ["", "   ", "0", "-10", "3.5", "abc", "90d"]) {
      expect(parsePositiveInt(badValue, 90)).toBe(90);
    }

    process.env.MCP_TOOL_CALLS_RETENTION_DAYS = "0";
    process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE = "-5";
    expect(getRetentionDays()).toBe(DEFAULT_RETENTION_DAYS);
    expect(getBatchSize()).toBe(DEFAULT_BATCH_SIZE);
  });

  it("parses valid positive integer env values", () => {
    process.env.MCP_TOOL_CALLS_RETENTION_DAYS = " 30 ";
    process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE = "1000";
    expect(getRetentionDays()).toBe(30);
    expect(getBatchSize()).toBe(1000);
  });
});

describe("runMcpToolCallsCleanup", () => {
  const originalRetention = process.env.MCP_TOOL_CALLS_RETENTION_DAYS;
  const originalBatchSize = process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.MCP_TOOL_CALLS_RETENTION_DAYS;
    delete process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE;
  });

  afterAll(() => {
    if (originalRetention === undefined) delete process.env.MCP_TOOL_CALLS_RETENTION_DAYS;
    else process.env.MCP_TOOL_CALLS_RETENTION_DAYS = originalRetention;

    if (originalBatchSize === undefined) delete process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE;
    else process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE = originalBatchSize;
  });

  it("skips the sweep when another instance holds the advisory lock", async () => {
    const client = createMockClient({ acquired: false });

    await expect(runMcpToolCallsCleanup()).resolves.toBeNull();

    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledWith(ACQUIRE_LOCK_SQL, [ADVISORY_LOCK_KEY]);
    expect(client.query).not.toHaveBeenCalledWith(DELETE_EXPIRED_MCP_TOOL_CALLS_SQL, expect.anything());
    expect(client.query).not.toHaveBeenCalledWith(DELETE_STALE_RATE_RESERVATIONS_SQL);
    expect(client.query).not.toHaveBeenCalledWith(RELEASE_LOCK_SQL, expect.anything());
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("deletes expired tool calls in batches, prunes stale reservations, and unlocks in finally", async () => {
    process.env.MCP_TOOL_CALLS_RETENTION_DAYS = "45";
    process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE = "2";
    const client = createMockClient({ batchCounts: [2, 2, 1], reservationCount: 4 });

    await expect(runMcpToolCallsCleanup()).resolves.toBe(5);

    const calls = client.query.mock.calls;
    expect(calls).toEqual([
      [ACQUIRE_LOCK_SQL, [ADVISORY_LOCK_KEY]],
      [DELETE_EXPIRED_MCP_TOOL_CALLS_SQL, [45, 2]],
      [DELETE_EXPIRED_MCP_TOOL_CALLS_SQL, [45, 2]],
      [DELETE_EXPIRED_MCP_TOOL_CALLS_SQL, [45, 2]],
      [DELETE_STALE_RATE_RESERVATIONS_SQL],
      [RELEASE_LOCK_SQL, [ADVISORY_LOCK_KEY]],
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("caps deletion at MAX_BATCHES_PER_SWEEP when every batch is full", async () => {
    process.env.MCP_TOOL_CALLS_CLEANUP_BATCH_SIZE = "10";
    const client = createMockClient({
      batchCounts: Array(MAX_BATCHES_PER_SWEEP + 5).fill(10),
    });

    await expect(runMcpToolCallsCleanup()).resolves.toBe(MAX_BATCHES_PER_SWEEP * 10);

    const deleteCalls = client.query.mock.calls.filter(
      ([sql]) => sql === DELETE_EXPIRED_MCP_TOOL_CALLS_SQL
    );
    expect(deleteCalls).toHaveLength(MAX_BATCHES_PER_SWEEP);
    expect(client.query).toHaveBeenCalledWith(RELEASE_LOCK_SQL, [ADVISORY_LOCK_KEY]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("treats missing rowCount as zero", async () => {
    const client = createMockClient({ batchCounts: [undefined], reservationCount: undefined });

    await expect(runMcpToolCallsCleanup()).resolves.toBe(0);
    expect(client.query).toHaveBeenCalledWith(DELETE_EXPIRED_MCP_TOOL_CALLS_SQL, [
      DEFAULT_RETENTION_DAYS,
      DEFAULT_BATCH_SIZE,
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("logs delete failures and still releases the advisory lock and client", async () => {
    const error = new Error("delete failed");
    const client = createMockClient({ deleteError: error });

    await expect(runMcpToolCallsCleanup()).resolves.toBeNull();

    expect(log_error).toHaveBeenCalledWith(error);
    expect(client.query).toHaveBeenCalledWith(RELEASE_LOCK_SQL, [ADVISORY_LOCK_KEY]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("logs unlock failures and still releases the client", async () => {
    const unlockError = new Error("unlock failed");
    const client = createMockClient({ batchCounts: [1], unlockError });

    await expect(runMcpToolCallsCleanup()).resolves.toBe(1);

    expect(log_error).toHaveBeenCalledWith(unlockError);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("logs connection failures without trying to unlock", async () => {
    const connectError = new Error("pool exhausted");
    (db.pool.connect as jest.Mock).mockRejectedValueOnce(connectError);

    await expect(runMcpToolCallsCleanup()).resolves.toBeNull();

    expect(log_error).toHaveBeenCalledWith(connectError);
  });
});
