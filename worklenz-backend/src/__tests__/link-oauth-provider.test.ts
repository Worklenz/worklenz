const mockDisconnectSockets = jest.fn();
jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(async () => ({ rows: [] })) } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));
jest.mock("../shared/io", () => ({ IO: { getInstance: () => ({ in: () => ({ disconnectSockets: mockDisconnectSockets }) }) } }));

import db from "../config/db";
import { disconnectUserEverywhere, linkGoogleAtSignIn, linkOAuthProvider } from "../shared/link-oauth-provider";

const query = db.query as jest.Mock;
beforeEach(() => jest.clearAllMocks());

it("links the provider in one statement, so the database resets and announces it atomically", async () => {
  await linkOAuthProvider("u-1", "google_id", "g-1");
  expect(query.mock.calls).toEqual([["UPDATE users SET google_id = $1 WHERE id = $2;", ["g-1", "u-1"]]]);
});

it("closes sockets here and on the other servers", async () => {
  await disconnectUserEverywhere("u-1");
  expect(mockDisconnectSockets).toHaveBeenCalledWith(true);
  expect(query).toHaveBeenCalledWith("SELECT pg_notify($1, $2);", ["user_sessions_revoked", "u-1"]);
});

describe("linkGoogleAtSignIn", () => {
  const failLink = () => query.mockRejectedValueOnce(new Error("deadlock"));

  it("links", async () => {
    expect(await linkGoogleAtSignIn("u-1", "g-1")).toBe("linked");
  });

  it("refuses the sign-in when linking had to end earlier access and failed", async () => {
    failLink();
    query.mockResolvedValueOnce({ rows: [{ needs_reset: true }] });
    expect(await linkGoogleAtSignIn("u-1", "g-1")).toBe("refused");
  });

  it("lets other accounts in unlinked", async () => {
    failLink();
    query.mockResolvedValueOnce({ rows: [{ needs_reset: false }] });
    expect(await linkGoogleAtSignIn("u-1", "g-1")).toBe("skipped");
  });

  it("refuses when it cannot tell", async () => {
    failLink();
    query.mockRejectedValueOnce(new Error("down"));
    expect(await linkGoogleAtSignIn("u-1", "g-1")).toBe("refused");
  });
});
