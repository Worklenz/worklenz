import { systemDiscussionScope } from "../services/client-portal-v2/discussion-access";
import { lockThreadForPosting, openThread } from "../services/client-portal-v2/discussions.service";

const ADMIN_SCOPE = systemDiscussionScope("team-1", "user-1");

const READ = /INSERT INTO client_portal_thread_reads/;
const row = { id: "th-1", context_type: "project", unread: true, created_at: "2026-01-01T00:00:00Z" };
const messages = [{ id: "m-1", body: "Hi" }, { id: "m-2", body: "Again" }];

const stub = (threadRows: unknown[], options: { failMessages?: boolean; stillUnread?: boolean } = {}) =>
  jest.fn(async (sql: string, _values?: unknown[]) => {
    if (READ.test(sql)) return { rows: [{ unread: options.stillUnread === true }] };
    if (/th\.id = \$3/.test(sql)) return { rows: threadRows };
    if (options.failMessages) throw new Error("database unavailable");
    return { rows: messages };
  });

describe("opening a discussion", () => {
  it("marks it read after loading, up to the messages that were loaded", async () => {
    const query = stub([row]);
    const thread = await openThread({ query } as never, ADMIN_SCOPE, "th-1");
    expect(thread.unread).toBe(false);
    const [sql, values] = query.mock.calls[query.mock.calls.length - 1];
    expect(sql).toMatch(READ);
    expect(sql).toContain("GREATEST");
    expect(values).toEqual(["th-1", "user-1", ["m-1", "m-2"]]);
  });

  it("reports it unread when a client message arrived after loading", async () => {
    const query = stub([row], { stillUnread: true });
    const thread = await openThread({ query } as never, ADMIN_SCOPE, "th-1");
    expect(thread.unread).toBe(true);
  });

  it("stays unread when it cannot be loaded or does not exist", async () => {
    const failing = stub([row], { failMessages: true });
    await expect(openThread({ query: failing } as never, ADMIN_SCOPE, "th-1")).rejects.toThrow("database unavailable");
    const missing = stub([]);
    await expect(openThread({ query: missing } as never, ADMIN_SCOPE, "th-1")).rejects.toMatchObject({ status: 404 });
    for (const query of [failing, missing]) {
      expect(query.mock.calls.some(([sql]) => READ.test(sql))).toBe(false);
    }
  });
});

describe("posting to a discussion", () => {
  it("holds the thread row, so message times follow commit order", async () => {
    const query = jest.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [] }));
    await lockThreadForPosting({ query } as never, "th-1");
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/^UPDATE client_portal_threads SET last_message_at/), ["th-1"]);
  });
});
