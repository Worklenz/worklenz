import { openThread } from "../services/client-portal-v2/discussions.service";

const READ = /INSERT INTO client_portal_thread_reads/;
const row = { id: "th-1", context_type: "project", unread: true, created_at: "2026-01-01T00:00:00Z" };

const stub = (threadRows: unknown[], failMessages = false) =>
  jest.fn(async (sql: string, _values?: unknown[]) => {
    if (/clock_timestamp/.test(sql)) return { rows: [{ at: "2026-01-02 00:00:00.123456+00" }] };
    if (/th\.id = \$3/.test(sql)) return { rows: threadRows };
    if (failMessages && !READ.test(sql)) throw new Error("database unavailable");
    return { rows: [] };
  });

describe("opening a discussion", () => {
  it("marks it read after loading, up to the moment loading started", async () => {
    const query = stub([row]);
    const thread = await openThread({ query } as never, "team-1", "user-1", "th-1");
    expect(thread.unread).toBe(false);
    const [sql, values] = query.mock.calls[query.mock.calls.length - 1];
    expect(sql).toMatch(READ);
    expect(sql).toContain("GREATEST");
    expect(values).toEqual(["th-1", "user-1", "2026-01-02 00:00:00.123456+00"]);
  });

  it("stays unread when it cannot be loaded or does not exist", async () => {
    const failing = stub([row], true);
    await expect(openThread({ query: failing } as never, "team-1", "user-1", "th-1")).rejects.toThrow("database unavailable");
    const missing = stub([]);
    await expect(openThread({ query: missing } as never, "team-1", "user-1", "th-1")).rejects.toMatchObject({ status: 404 });
    for (const query of [failing, missing]) {
      expect(query.mock.calls.some(([sql]) => READ.test(sql))).toBe(false);
    }
  });
});
