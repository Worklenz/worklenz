import { getPortalCounts } from "../services/client-portal-v2/counts.service";
import { containsPattern } from "../services/client-portal-v2/list-params";

describe("containsPattern", () => {
  it("matches wildcard characters literally", () => {
    expect(containsPattern("Acme")).toBe("%Acme%");
    expect(containsPattern("a_b")).toBe("%a\\_b%");
    expect(containsPattern("50%")).toBe("%50\\%%");
    expect(containsPattern("a\\b")).toBe("%a\\\\b%");
  });
});

describe("portal counts", () => {
  it("counts unread threads for Discussions and unanswered ones of live clients for the Inbox", async () => {
    const query = jest.fn(async (sql: string) => ({
      rows: /u\.unread/.test(sql)
        ? [{ unread: 5, needs_reply: 3 }]
        : [{ awaiting_approvals: 9, review_change_requests: 1, changes_requested_approvals: 1, approved_change_requests: 1 }],
    }));

    const counts = await getPortalCounts({ query } as never, "team-1", "user-1");

    expect(counts.unread_threads).toBe(5);
    expect(counts.inbox_waiting).toBe(6);
    const [threadsSql] = query.mock.calls.find(([sql]) => /u\.unread/.test(sql))!;
    expect(threadsSql).toMatch(/COUNT\(lc\.id\) FILTER \(WHERE u\.needs_reply\)/);
    expect(threadsSql).toMatch(/lc\.team_id = \$1 AND lc\.deleted_at IS NULL/);
  });
});
