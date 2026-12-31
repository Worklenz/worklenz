const mockClientQuery = jest.fn();
const mockRelease = jest.fn();
jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn(async () => ({ query: mockClientQuery, release: mockRelease })) } },
}));

import db from "../config/db";
import { ensureWorkspace } from "../shared/ensure-workspace";

const query = db.query as jest.Mock;
const makeReq = (user?: object) => ({ user }) as any;

beforeEach(() => {
  query.mockReset();
  mockClientQuery.mockReset().mockResolvedValue({ rows: [] });
  mockRelease.mockReset();
});

describe("ensureWorkspace", () => {
  it("does nothing without a user, or when there already is a team", async () => {
    expect(await ensureWorkspace(makeReq())).toBeNull();
    expect(await ensureWorkspace(makeReq({ id: "u-1", team_id: "t-1" }))).toBe("t-1");
    expect(mockClientQuery).not.toHaveBeenCalled();
  });

  it("creates the workspace under a lock on the user and reloads the session", async () => {
    query.mockResolvedValueOnce({ rows: [{ user: { id: "u-1", team_id: "t-9" } }] });
    const req = makeReq({ id: "u-1", name: "Jane" });
    expect(await ensureWorkspace(req, " <i>Acme</i> ")).toBe("t-9");
    expect(req.user.team_id).toBe("t-9");
    const statements = mockClientQuery.mock.calls.map(call => String(call[0]));
    expect(statements[1]).toContain("FOR UPDATE");
    expect(statements[2]).toContain("create_signup_workspace");
    expect(mockClientQuery.mock.calls[2][1].slice(0, 2)).toEqual(["u-1", "Acme"]);
    expect(statements[3]).toBe("COMMIT");
  });

  it("rolls back and frees the connection when creation fails", async () => {
    mockClientQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("create_signup_workspace")) throw new Error("boom");
      return { rows: [] };
    });
    await expect(ensureWorkspace(makeReq({ id: "u-1" }))).rejects.toThrow("boom");
    expect(mockClientQuery).toHaveBeenLastCalledWith("ROLLBACK");
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});
