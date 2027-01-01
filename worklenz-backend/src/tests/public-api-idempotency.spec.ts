jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));

import express, { NextFunction, Request, Response } from "express";
import { Server } from "http";
import { AddressInfo } from "net";
import db from "../config/db";
import { markPublicApiCommitted, publicApiIdempotency } from "../public-api/idempotency";
import { isPublicApiPath, sendPublicApiError } from "../public-api/errors";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;

describe("publicApiIdempotency", () => {
  let server: Server;
  let baseUrl: string;
  let handlerCalls = 0;

  beforeAll((done) => {
    const app = express();
    app.use(express.json());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as any).publicApiAuth = {
        apiKeyId: "k-1",
        userId: "u-1",
        teamId: "t-1",
        organizationId: "o-1",
        scopes: ["read", "write"],
        keyName: "Test",
        keyPrefix: "wlz_pat_test",
      };
      next();
    });
    app.post("/v1/items", publicApiIdempotency, (req: Request, res: Response) => {
      handlerCalls++;
      if (req.body?.failAfterCommit) {
        markPublicApiCommitted(res);
        return sendPublicApiError(req, res, 500, "internal_error", "boom");
      }
      if (req.body?.fail) {
        return sendPublicApiError(req, res, 500, "internal_error", "boom");
      }
      return res.status(201).json({ id: "item-1", count: handlerCalls });
    });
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
    handlerCalls = 0;
  });

  const post = (body: unknown, key?: string) =>
    fetch(`${baseUrl}/v1/items`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key !== undefined ? { "idempotency-key": key } : {}),
      },
      body: JSON.stringify(body),
    });

  it("passes through when Idempotency-Key header is omitted", async () => {
    const res = await post({ a: 1 });
    expect(res.status).toBe(201);
    expect(handlerCalls).toBe(1);
    expect(mockedDb.query).not.toHaveBeenCalled();
  });

  it("rejects blank or control-char Idempotency-Key with 400", async () => {
    const res = await post({ a: 1 }, "   ");
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe("invalid_request");
    expect(handlerCalls).toBe(0);
  });

  it("replays the first response for the same key and canonical body within 24h", async () => {
    const stored = new Map<string, any>();
    mockedDb.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("DELETE FROM public_api_idempotency_keys")) return createQueryResult([]);
      if (sql.startsWith("INSERT INTO public_api_idempotency_keys")) {
        const slot = `${params[0]}:${params[1]}:${params[3]}:${params[4]}`;
        if (stored.has(slot)) return createQueryResult([]);
        stored.set(slot, { id: "idem-1", request_hash: params[5], status_code: null, response_body: null, is_stale: false });
        return createQueryResult([{ id: "idem-1" }]);
      }
      if (sql.startsWith("SELECT id, request_hash")) {
        const slot = `${params[0]}:${params[1]}:${params[2]}:${params[3]}`;
        const row = stored.get(slot);
        return createQueryResult(row ? [row] : []);
      }
      if (sql.startsWith("UPDATE public_api_idempotency_keys")) {
        const row = [...stored.values()][0];
        if (row) {
          row.status_code = params[1];
          row.response_body = JSON.parse(String(params[2]));
        }
        return createQueryResult([]);
      }
      return createQueryResult([]);
    });

    const first = await post({ b: 2, a: 1 }, "key-123");
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ id: "item-1", count: 1 });

    // Allow finish listener UPDATE to settle
    await new Promise((r) => setTimeout(r, 20));

    // Reordered keys produce the exact same canonical hash.
    const replay = await post({ a: 1, b: 2 }, "key-123");
    expect(replay.status).toBe(201);
    expect(replay.headers.get("x-idempotency-replayed")).toBe("true");
    expect(await replay.json()).toEqual({ id: "item-1", count: 1 });
    expect(handlerCalls).toBe(1);
  });

  it("returns 409 conflict when the same key is reused with a different body", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([])) // DELETE expired
      .mockResolvedValueOnce(createQueryResult([])) // INSERT conflict
      .mockResolvedValueOnce(
        createQueryResult([{ id: "idem-1", request_hash: "different", status_code: 201, response_body: { id: "x" }, is_stale: false }])
      );

    const res = await post({ a: 2 }, "key-123");
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error.code).toBe("conflict");
    expect(handlerCalls).toBe(0);
  });

  it("returns 409 idempotency_in_progress for concurrent duplicate claims", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([])) // DELETE expired
      .mockResolvedValueOnce(createQueryResult([])) // INSERT conflict
      .mockResolvedValueOnce(
        createQueryResult([{ id: "idem-1", request_hash: expect.any(String), status_code: null, response_body: null, is_stale: false }])
      );
    // Compute real hash for matching body
    const { hashRequestBody } = require("../public-api/idempotency");
    mockedDb.query.mockReset();
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([]))
      .mockResolvedValueOnce(createQueryResult([]))
      .mockResolvedValueOnce(
        createQueryResult([{ id: "idem-1", request_hash: hashRequestBody({ a: 1 }), status_code: null, response_body: null, is_stale: false }])
      );

    const res = await post({ a: 1 }, "key-123");
    expect(res.status).toBe(409);
    expect(res.headers.get("retry-after")).toBe("1");
    const json = await res.json();
    expect(json.error.code).toBe("idempotency_in_progress");
    expect(handlerCalls).toBe(0);
  });

  it("deletes claim row on 5xx response so transient failures can be retried", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([])) // DELETE expired
      .mockResolvedValueOnce(createQueryResult([{ id: "idem-5xx" }])) // INSERT claim
      .mockResolvedValueOnce(createQueryResult([])); // DELETE claim on 500

    const res = await post({ fail: true }, "key-fail");
    expect(res.status).toBe(500);
    await new Promise((r) => setTimeout(r, 20));

    expect(mockedDb.query).toHaveBeenCalledWith(
      "DELETE FROM public_api_idempotency_keys WHERE id = $1",
      ["idem-5xx"]
    );
  });

  it("keeps the claim on a 5xx after the write was committed, so a retry cannot repeat it", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([])) // DELETE expired
      .mockResolvedValueOnce(createQueryResult([{ id: "idem-committed" }])); // INSERT claim
    expect((await post({ failAfterCommit: true }, "key-committed")).status).toBe(500);
    expect(mockedDb.query).toHaveBeenCalledTimes(2);
  });

  it("matches /v1 paths cleanly", () => {
    expect(isPublicApiPath("/v1")).toBe(true);
    expect(isPublicApiPath("/v1/projects?limit=10")).toBe(true);
    expect(isPublicApiPath("/V1/projects")).toBe(true);
    expect(isPublicApiPath("/v10/projects")).toBe(false);
    expect(isPublicApiPath("/api/v1/projects")).toBe(false);
  });
});
