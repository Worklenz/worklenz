jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import db from "../config/db";
import { serialize } from "../passport/serialize";
import { isLoginRevoked } from "../shared/access-epoch";

const query = db.query as jest.Mock;
beforeEach(() => query.mockReset());

describe("access epoch", () => {
  it("is stored for password logins only", () => {
    const done = jest.fn();
    serialize({ id: "u-1", access_epoch: 0 } as any, done);
    serialize({ id: "u-1" } as any, done);
    serialize(null as any, done);
    expect(done.mock.calls.map(call => call[1])).toEqual([{ id: "u-1", access_epoch: 0 }, { id: "u-1" }, { id: null }]);
  });

  it.each([[0, false], [1, true]])("a login at epoch 0 when the account is at %p: revoked %p", async (access_epoch, revoked) => {
    query.mockResolvedValue({ rows: [{ access_epoch }] });
    expect(await isLoginRevoked({ id: "u-1", access_epoch: 0 })).toBe(revoked);
  });

  it("leaves sessions without an epoch alone, without a query", async () => {
    expect(await isLoginRevoked({ id: "u-1" })).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});
