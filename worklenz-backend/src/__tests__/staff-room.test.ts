jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import db from "../config/db";
import { isStaffAdmitted, joinStaffRoom } from "../socket.io/staff-room";

const query = db.query as jest.Mock;
const makeSocket = (access_epoch?: number) => ({
  request: { sessionID: "s-1", session: { passport: { user: { id: "u-1", access_epoch } } } },
  data: {}, connected: true, join: jest.fn(), leave: jest.fn(), disconnect: jest.fn(),
}) as any;
const answer = (epoch: number, sessions: number) =>
  query.mockImplementation(async (sql: string) =>
    ({ rows: sql.includes("access_epoch") ? [{ access_epoch: epoch }] : Array(sessions).fill({}) }));

beforeEach(() => query.mockReset());

describe("joinStaffRoom", () => {
  it("keeps a live session connected, checking only after joining", async () => {
    const socket = makeSocket(0);
    answer(0, 1);
    socket.join.mockImplementation(() => expect(query).not.toHaveBeenCalled());
    expect(await joinStaffRoom(socket, "u-1")).toBe(true);
    expect(socket.join).toHaveBeenCalledWith("user:u-1");
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it("admits a socket only once its check has passed, and not after it has closed", async () => {
    const socket = makeSocket(0);
    answer(0, 1);
    const joining = joinStaffRoom(socket, "u-1");
    expect(isStaffAdmitted(socket)).toBe(false);
    await joining;
    expect(isStaffAdmitted(socket)).toBe(true);
    socket.connected = false;
    expect(isStaffAdmitted(socket)).toBe(false);
  });

  it.each([
    ["its session was deleted while connecting", undefined, 0, 0],
    ["its login was revoked but the session saved afterwards", 0, 1, 1],
  ])("closes the socket when %s", async (_name, loginEpoch, currentEpoch, sessions) => {
    const socket = makeSocket(loginEpoch as number | undefined);
    answer(currentEpoch as number, sessions as number);
    expect(await joinStaffRoom(socket, "u-1")).toBe(false);
    expect(socket.leave).toHaveBeenCalledWith("user:u-1");
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(isStaffAdmitted(socket)).toBe(false);
  });

  it("reports a failed check, so the caller closes the connection", async () => {
    query.mockRejectedValue(new Error("down"));
    await expect(joinStaffRoom(makeSocket(0), "u-1")).rejects.toThrow("down");
  });
});
