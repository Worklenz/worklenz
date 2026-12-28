jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

import { APPROVAL_STATUSES } from "../services/client-portal-v2/approvals.service";
import { CHANGE_REQUEST_STATUSES } from "../services/client-portal-v2/change-requests.service";
import {
  approvalState,
  changeRequestState,
  getInbox,
  parseInboxQuery,
  quoteState,
  threadState,
} from "../services/client-portal-v2/inbox.service";
import { QUOTE_STATUSES } from "../controllers/client-portal/client-portal-quote-helpers";
import { createQueryResult } from "./utils/db-mock";

const query = jest.fn();
const q = { query };
const CLIENT_ID = "00000000-0000-4000-8000-000000000010";

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue(createQueryResult([]));
});

const stub = (handlers: Array<[RegExp, any[]]>) =>
  query.mockImplementation(async (sql: string) => {
    const match = handlers.find(([pattern]) => pattern.test(sql));
    return createQueryResult(match ? match[1] : []);
  });

const APPROVALS = /FROM client_portal_approvals a\s+JOIN clients lc/;
const REQUESTS = /FROM client_portal_change_requests r\s+JOIN clients lc/;
const THREADS = /u\.context_label AS title/;
const QUOTES = /FROM client_portal_quotes qt\s+JOIN clients lc/;

describe("inbox side and reason", () => {
  it("maps every approval status", () => {
    expect(Object.fromEntries(APPROVAL_STATUSES.map(s => [s, approvalState(s)]))).toEqual({
      draft: null,
      awaiting: { side: "client", reason: "awaiting_decision" },
      approved: null,
      changes_requested: { side: "you", reason: "changes_requested" },
      cancelled: null,
    });
  });

  it("maps every change request status", () => {
    expect(Object.fromEntries(CHANGE_REQUEST_STATUSES.map(s => [s, changeRequestState(s, false)]))).toEqual({
      submitted: { side: "you", reason: "needs_review" },
      under_review: { side: "you", reason: "needs_estimate" },
      more_info: { side: "client", reason: "awaiting_information" },
      approved: { side: "you", reason: "ready_to_convert" },
      rejected: null,
      in_progress: null,
      completed: null,
      cancelled: null,
    });
  });

  it("asks for a review rather than an estimate once there is one", () => {
    expect(changeRequestState("under_review", true)).toEqual({ side: "you", reason: "needs_review" });
  });

  it("lists only sent quotes", () => {
    expect(QUOTE_STATUSES.filter(s => quoteState(s))).toEqual(["sent"]);
    expect(quoteState("sent")).toEqual({ side: "client", reason: "quote_sent" });
  });

  const thread = { needsReply: false, unread: false, contextType: "project", hiddenFromClient: false, lastSide: "internal", isRecent: true };

  it("keeps a client message on the team until it is answered or done, whatever it is about", () => {
    const waiting = { ...thread, needsReply: true, lastSide: "client", contextType: "approval" };
    expect(threadState({ ...waiting, unread: true })).toEqual({ side: "you", reason: "unread_message" });
    expect(threadState(waiting)).toEqual({ side: "you", reason: "needs_reply" });
  });

  it("does not wait on someone who has not read a message a colleague answered", () => {
    expect(threadState({ ...thread, unread: true })).toEqual({ side: "client", reason: "awaiting_reply" });
  });

  it("waits for the client's reply when the team spoke last", () => {
    expect(threadState(thread)).toEqual({ side: "client", reason: "awaiting_reply" });
  });

  it.each([
    ["the client spoke last and it was marked as done", { lastSide: "client" }],
    ["the client cannot see the thread", { hiddenFromClient: true }],
    ["the conversation went quiet long ago", { isRecent: false }],
    ["the approval is listed on its own", { contextType: "approval" }],
    ["the change request is listed on its own", { contextType: "change_request" }],
  ])("drops a read thread when %s", (_name, over) => {
    expect(threadState({ ...thread, ...over })).toBeNull();
  });
});

describe("inbox query validation", () => {
  it("accepts no filters", () => {
    expect(parseInboxQuery({})).toEqual({ type: null, clientId: null });
  });

  it.each([
    ["an unknown type", { type: "invoice" }],
    ["a repeated type", { type: ["quote", "message"] }],
    ["a malformed client id", { client_id: "1 OR 1=1" }],
  ])("rejects %s", (_name, input) => {
    expect(() => parseInboxQuery(input)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe("inbox list", () => {
  const item = (over: Record<string, unknown>) => ({
    title: "T",
    ref: null,
    client_id: CLIENT_ID,
    client_name: "Acme",
    project_id: null,
    project_name: null,
    excerpt: null,
    total_count: 1,
    ...over,
  });

  it("scopes every source to the team, skipping deleted clients", async () => {
    await getInbox(q, "team-1", "user-1", { type: null, clientId: CLIENT_ID });
    expect(query).toHaveBeenCalledTimes(4);
    for (const [sql, values] of query.mock.calls) {
      expect(sql).toMatch(/lc\.team_id = \$1 AND lc\.deleted_at IS NULL/);
      expect(values[0]).toBe("team-1");
      expect(values).toContain(CLIENT_ID);
    }
    const threads = query.mock.calls.find(([sql]) => THREADS.test(sql))!;
    expect(threads[1][1]).toBe("user-1"); // unread is per staff user
  });

  it("lists what waits on the team first, newest first within each side", async () => {
    stub([
      [APPROVALS, [item({ id: "a", status: "awaiting", updated_at: "2026-03-04T00:00:00Z" })]],
      [REQUESTS, [item({ id: "r", status: "submitted", updated_at: "2026-03-01T00:00:00Z" })]],
      [THREADS, [item({ id: "t", needs_reply: true, unread: true, last_message_id: "m-1", excerpt: "<p>Hi</p>", updated_at: "2026-03-02T00:00:00Z" })]],
      [QUOTES, [item({ id: "q", status: "sent", updated_at: "2026-03-05T00:00:00Z" })]],
    ]);
    const list = await getInbox(q, "team-1", "user-1", { type: null, clientId: null });
    expect(list.items.map(i => i.id)).toEqual(["t", "r", "q", "a"]);
    expect(list.items[0].excerpt).toBe("Hi");
    expect(list.items[0].last_message_id).toBe("m-1");
    expect(list.items[1].last_message_id).toBeNull();
    expect(list.counts).toEqual({ all: 4, approval: 1, change_request: 1, message: 1, quote: 1 });
  });

  it("filters the items by type but not the counts, and reports totals past the row limit", async () => {
    stub([
      [APPROVALS, [item({ id: "a", status: "awaiting", updated_at: "2026-03-04T00:00:00Z", total_count: 450 })]],
      [QUOTES, [item({ id: "q", status: "sent", updated_at: "2026-03-05T00:00:00Z" })]],
    ]);
    const list = await getInbox(q, "team-1", "user-1", { type: "quote", clientId: null });
    expect(list.items.map(i => i.id)).toEqual(["q"]);
    expect(list.counts).toEqual({ all: 451, approval: 450, change_request: 0, message: 0, quote: 1 });
  });
});
