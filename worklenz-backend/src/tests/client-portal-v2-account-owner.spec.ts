jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

import { parseAccountOwnerId, setAccountOwner } from "../services/client-portal-v2/account-owner.service";
import { createQueryResult } from "./utils/db-mock";

const query = jest.fn();
const tx = { query };
const MEMBER = "00000000-0000-4000-8000-000000000004";
const actor = { side: "internal" as const, name: "Sam", userId: "user-1" };
const input = { teamId: "team-1", organizationId: "client-1", teamMemberId: MEMBER, actor };

const CLIENT = /SELECT[\s\S]+account_owner_id\s+FROM clients/;
const MEMBER_LOOKUP = /FROM team_members tm/;
const UPDATE = /UPDATE clients SET account_owner_id/;
const AUDIT = /INSERT INTO client_portal_audit_events/;

const stub = (handlers: Array<[RegExp, any[]]>) =>
  query.mockImplementation(async (sql: string) => {
    const match = handlers.find(([pattern]) => pattern.test(sql));
    return createQueryResult(match ? match[1] : []);
  });
const call = (pattern: RegExp) => query.mock.calls.find(([sql]) => pattern.test(sql));

beforeEach(() => query.mockReset());

describe("account owner input", () => {
  it("accepts a team member id or null", () => {
    expect(parseAccountOwnerId(MEMBER)).toBe(MEMBER);
    expect(parseAccountOwnerId(null)).toBeNull();
  });

  it.each([undefined, "", "sam", 42, [MEMBER]])("rejects %p", value => {
    expect(() => parseAccountOwnerId(value)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe("setting the account owner", () => {
  it("answers 404 for a client of another team or a deleted one, writing nothing", async () => {
    stub([]);
    await expect(setAccountOwner(tx, input)).rejects.toMatchObject({ status: 404 });
    expect(call(CLIENT)![0]).toMatch(/team_id = \$2 AND deleted_at IS NULL/);
    expect(call(UPDATE)).toBeUndefined();
  });

  it("rejects someone who is not an active member of this team", async () => {
    stub([[CLIENT, [{ name: "Acme", account_owner_id: null }]]]);
    await expect(setAccountOwner(tx, input)).rejects.toMatchObject({ status: 400, code: "INVALID_ACCOUNT_OWNER" });
    const [sql, values] = call(MEMBER_LOOKUP)!;
    expect(sql).toMatch(/tm\.team_id = \$2 AND tm\.active IS TRUE/);
    expect(values).toEqual([MEMBER, "team-1"]);
    expect(call(UPDATE)).toBeUndefined();
  });

  it("saves the owner and records an audit event", async () => {
    stub([
      [CLIENT, [{ name: "Acme", account_owner_id: null }]],
      [MEMBER_LOOKUP, [{ name: "Sam Staff" }]],
    ]);
    await setAccountOwner(tx, input);
    expect(call(UPDATE)![1]).toEqual(["client-1", "team-1", MEMBER]);
    const values = call(AUDIT)![1];
    expect(values[8]).toBe("Account owner changed");
    expect(values[11]).toBe("Acme · Sam Staff");
  });

  it("clears the owner without looking a member up", async () => {
    stub([[CLIENT, [{ name: "Acme", account_owner_id: MEMBER }]]]);
    await setAccountOwner(tx, { ...input, teamMemberId: null });
    expect(call(MEMBER_LOOKUP)).toBeUndefined();
    expect(call(UPDATE)![1]).toEqual(["client-1", "team-1", null]);
    expect(call(AUDIT)).toBeDefined();
  });

  it("does nothing when the owner is unchanged", async () => {
    stub([
      [CLIENT, [{ name: "Acme", account_owner_id: MEMBER }]],
      [MEMBER_LOOKUP, [{ name: "Sam Staff" }]],
    ]);
    await setAccountOwner(tx, input);
    expect(call(UPDATE)).toBeUndefined();
    expect(call(AUDIT)).toBeUndefined();
  });
});
