const mockLockClient = { query: jest.fn(), release: jest.fn() };
jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn(async () => mockLockClient) } },
}));

import db from "../config/db";
import { runDomainRecheck } from "../cron_jobs/domain-recheck-job";

const query = db.query as jest.Mock;

beforeEach(() => {
  query.mockReset();
  mockLockClient.query.mockReset();
  mockLockClient.release.mockReset();
});

const lock = (acquired: boolean) => mockLockClient.query.mockResolvedValueOnce({ rows: [{ acquired }] });

describe("runDomainRecheck", () => {
  it("skips when another instance holds the lock, and does not unlock", async () => {
    lock(false);
    expect(await runDomainRecheck(jest.fn())).toBeNull();
    expect(query).not.toHaveBeenCalled();
    expect(mockLockClient.query).toHaveBeenCalledTimes(1);
    expect(mockLockClient.release).toHaveBeenCalledWith(false);
  });

  it("demotes domains whose record is gone and keeps the rest", async () => {
    lock(true);
    mockLockClient.query.mockResolvedValue({ rows: [] }); // unlock
    query
      .mockResolvedValueOnce({
        rows: [
          { id: "d1", domain: "kept.com", verification_token: "t1" },
          { id: "d2", domain: "gone.com", verification_token: "t2" },
        ],
      })
      .mockResolvedValue({ rows: [] });
    const check = jest.fn(async (domain: string) => domain === "kept.com");

    expect(await runDomainRecheck(check)).toBe(1);

    const updates = query.mock.calls.slice(1).map(call => [call[0] as string, call[1]]);
    expect(updates[0][1]).toEqual(["d1"]);
    expect(updates[0][0]).not.toContain("'PENDING'");
    expect(updates[1][1]).toEqual(["d2"]);
    expect(updates[1][0]).toContain("status = 'PENDING'");
    expect(mockLockClient.query).toHaveBeenLastCalledWith("SELECT pg_advisory_unlock($1);", [expect.any(Number)]);
    expect(mockLockClient.release).toHaveBeenCalledWith(false);
  });

  it.each([
    ["keeps a domain verified when the lookup itself fails", 0],
    ["demotes a domain whose lookups have failed for too long", 1],
  ])("%s", async (_name, expired) => {
    lock(true);
    mockLockClient.query.mockResolvedValue({ rows: [] }); // unlock
    query.mockResolvedValueOnce({ rows: [{ id: "d1", domain: "slow.com", verification_token: "t1" }] })
      .mockResolvedValueOnce({ rows: [], rowCount: expired });
    const check = jest.fn().mockRejectedValue(Object.assign(new Error("timeout"), { code: "ETIMEOUT" }));

    expect(await runDomainRecheck(check)).toBe(expired);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toContain("COALESCE(last_checked_at, verified_at) < CURRENT_TIMESTAMP - INTERVAL '30 days'");
    expect(query.mock.calls[1][1]).toEqual(["d1"]);
  });
});
