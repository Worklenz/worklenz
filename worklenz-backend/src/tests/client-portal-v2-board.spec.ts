jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

import {
  BOARD_SORTS,
  getClientBoardRow,
  listClientBoard,
  mapBoardRow,
  parseBoardQuery,
} from "../services/client-portal-v2/board.service";
import { createQueryResult } from "./utils/db-mock";

const query = jest.fn();
const q = { query };
const sqlOf = () => String(query.mock.calls[0][0]);
const valuesOf = () => query.mock.calls[0][1] as unknown[];

const row = (over: Record<string, unknown> = {}) => ({
  id: "client-1",
  name: "Acme",
  client_status: "active",
  created_at: new Date("2026-01-01T00:00:00Z"),
  has_active_user: false,
  has_invited_user: false,
  active_projects: 0,
  hours_this_month: 0,
  waiting_on_you: 0,
  outstanding: [],
  open_quotes: [],
  ...over,
});

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue(createQueryResult([]));
});

describe("board query validation", () => {
  it("defaults to active clients by recent activity", () => {
    expect(parseBoardQuery({})).toEqual({
      filter: "active",
      sort: "recent_activity",
      reverse: false,
      search: "",
      page: 1,
      limit: 20,
    });
  });

  it("caps the page size", () => {
    expect(parseBoardQuery({ limit: "5000" }).limit).toBe(100);
  });

  it.each([
    ["an unknown sort", { sort: "id; DROP TABLE clients" }],
    ["an inherited key as a sort", { sort: "toString" }],
    ["a repeated sort", { sort: ["name", "hours"] }],
    ["an unknown filter", { filter: "deleted" }],
    ["a reverse that is not a boolean", { reverse: "yes" }],
    ["a page of zero", { page: "0" }],
    ["a limit that is not a number", { limit: "ten" }],
    ["an oversized search", { search: "a".repeat(201) }],
  ])("rejects %s", (_name, input) => {
    expect(() => parseBoardQuery(input)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe("board tenant scoping", () => {
  it("lists only live clients of the signed-in team", async () => {
    await listClientBoard(q, "team-1", "user-1", parseBoardQuery({}));
    expect(sqlOf()).toMatch(/WHERE c\.team_id = \$1 AND c\.deleted_at IS NULL/);
    expect(valuesOf().slice(0, 2)).toEqual(["team-1", "user-1"]);
  });

  it("scopes a single row by team as well as id, and answers 404 when it is not there", async () => {
    await expect(getClientBoardRow(q, "team-1", "user-1", "client-9")).rejects.toMatchObject({ status: 404 });
    expect(sqlOf()).toMatch(/c\.team_id = \$1 AND c\.deleted_at IS NULL AND c\.id = \$3/);
    expect(valuesOf()).toEqual(["team-1", "user-1", "client-9"]);
  });

  it("binds the search text instead of writing it into the SQL", async () => {
    await listClientBoard(q, "team-1", "user-1", parseBoardQuery({ search: "x' OR 1=1 --" }));
    expect(sqlOf()).not.toContain("OR 1=1");
    expect(valuesOf()[2]).toBe("%x' OR 1=1 --%");
  });
});

describe("board sorting", () => {
  it.each([
    ["recent_activity", "f.activity_at DESC"],
    ["waiting_on_you", "f.waiting_on_you DESC"],
    ["outstanding", "f.top_outstanding DESC"],
    ["overdue", "f.overdue_since ASC"],
    ["hours", "f.hours_this_month DESC"],
    ["next_date", "f.next_on ASC"],
    ["client_since", "f.created_at DESC"],
    ["name", "LOWER(f.name) ASC"],
  ])("orders %s in its natural direction with blanks last", async (sort, expected) => {
    await listClientBoard(q, "team-1", "user-1", parseBoardQuery({ sort }));
    expect(sqlOf()).toContain(`ORDER BY ${expected} NULLS LAST`);
  });

  it("reverses the direction and still keeps blanks last", async () => {
    await listClientBoard(q, "team-1", "user-1", parseBoardQuery({ sort: "overdue", reverse: "true" }));
    expect(sqlOf()).toContain("ORDER BY f.overdue_since DESC NULLS LAST");
  });

  it("covers every sort in the contract", () => {
    expect(Object.keys(BOARD_SORTS)).toHaveLength(8);
  });
});

describe("board results", () => {
  it("takes the total from the chosen filter and keeps the counts when the page is empty", async () => {
    query.mockResolvedValue(createQueryResult([{ id: null, count_active: 3, count_attention: 1, count_all: 7 }]));
    const list = await listClientBoard(q, "team-1", "user-1", parseBoardQuery({ filter: "attention", page: "4" }));
    expect(list).toEqual({ items: [], total: 1, page: 4, limit: 20, counts: { active: 3, attention: 1, all: 7 } });
  });

  it.each([
    [{ client_status: "inactive", has_active_user: true }, "inactive"],
    [{ has_active_user: true, has_invited_user: true }, "active"],
    [{ has_invited_user: true }, "invited"],
    [{}, "none"],
  ])("derives the portal status from %j", (over, expected) => {
    expect(mapBoardRow(row(over)).portal_status).toBe(expected);
  });

  it.each([true, false])("keeps the account owner and says whether they are active (%s)", isActive => {
    const view = mapBoardRow(row({ owner_id: "tm-1", owner_name: "Sam", owner_is_active: isActive }));
    expect(view.account_owner).toEqual({ team_member_id: "tm-1", name: "Sam", avatar_url: null, is_active: isActive });
  });

  it("keeps currencies apart and shows a message as plain text", () => {
    const view = mapBoardRow(
      row({
        outstanding: [
          { currency: "LKR", amount: 900 },
          { currency: "USD", amount: 100 },
        ],
        activity_at: new Date("2026-02-01T00:00:00Z"),
        activity_kind: "message",
        activity_title: "<p>Hello <b>there</b></p>",
      })
    );
    expect(view.outstanding).toHaveLength(2);
    expect(view.last_activity).toEqual({ at: "2026-02-01T00:00:00.000Z", kind: "message", title: "Hello there" });
    expect(view.account_owner).toBeNull();
    expect(view.primary_contact).toBeNull();
    expect(view.next_date).toBeNull();
  });
});
