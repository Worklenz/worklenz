const mockSockets = new Map<string, any>();
jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/io", () => ({ IO: { getInstance: () => ({ sockets: { sockets: mockSockets } }) } }));

import { disconnectStaleSockets } from "../pg_notify_listeners/db-user-sessions-revoked";

const addSocket = (sessionID: string, userId?: string) => {
  const socket = {
    request: { sessionID, session: userId ? { passport: { user: { id: userId } } } : {} },
    disconnect: jest.fn(),
  };
  mockSockets.set(sessionID, socket);
  return socket;
};

beforeEach(() => mockSockets.clear());

describe("disconnectStaleSockets", () => {
  it("closes only staff sockets whose session was deleted", async () => {
    const live = addSocket("s-live", "u-1");
    const revoked = addSocket("s-revoked", "u-2");
    const clientPortal = addSocket("s-portal");
    const query = jest.fn().mockResolvedValue({ rows: [{ sid: "s-live" }] });

    await disconnectStaleSockets({ query } as any);

    expect(query.mock.calls[0][1]).toEqual([["s-live", "s-revoked"]]);
    expect(revoked.disconnect).toHaveBeenCalledWith(true);
    expect(live.disconnect).not.toHaveBeenCalled();
    expect(clientPortal.disconnect).not.toHaveBeenCalled();
  });

  it("does not query when there are no staff sockets", async () => {
    const query = jest.fn();
    await disconnectStaleSockets({ query } as any);
    expect(query).not.toHaveBeenCalled();
  });
});
