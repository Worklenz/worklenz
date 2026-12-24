jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
const mockDisconnect = jest.fn();
const mockIn = jest.fn(() => ({ disconnectSockets: mockDisconnect }));
jest.mock("../shared/io", () => ({ IO: { getInstance: () => ({ in: mockIn }) } }));

import db from "../config/db";
import { linkOAuthProvider } from "../shared/link-oauth-provider";

const query = db.query as jest.Mock;
const row = (has_password: boolean) => ({ rows: [{ has_password }] });

beforeEach(() => {
  query.mockReset();
  mockDisconnect.mockReset();
  mockIn.mockClear();
});

describe("linkOAuthProvider", () => {
  it("closes the account's sockets when linking cleared its password", async () => {
    query.mockResolvedValueOnce(row(true)).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce(row(false));
    await linkOAuthProvider("u-1", "google_id", "g-1");
    expect(mockIn).toHaveBeenCalledWith("user:u-1");
    expect(mockDisconnect).toHaveBeenCalledWith(true);
    // and tells the other server instances
    expect(query).toHaveBeenLastCalledWith("SELECT pg_notify($1, $2);", ["user_sessions_revoked", "u-1"]);
  });

  it("leaves sockets alone when the password was kept", async () => {
    query.mockResolvedValueOnce(row(true)).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce(row(true));
    await linkOAuthProvider("u-1", "apple_id", "a-1");
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("does nothing extra for an account without a password", async () => {
    query.mockResolvedValueOnce(row(false)).mockResolvedValueOnce({ rows: [] });
    await linkOAuthProvider("u-1", "google_id", "g-1");
    expect(query).toHaveBeenCalledTimes(2);
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("disconnects when it cannot check whether the password was cleared", async () => {
    query
      .mockResolvedValueOnce(row(true))
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce({ rows: [] });
    await linkOAuthProvider("u-1", "google_id", "g-1");
    expect(mockDisconnect).toHaveBeenCalledWith(true);
  });
});
