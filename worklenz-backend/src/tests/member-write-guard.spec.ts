import { Socket } from "socket.io";
import db from "../config/db";
import { guardMemberSocketWrites } from "../socket.io/member-write-guard";
import { SocketEvents } from "../socket.io/events";

jest.mock("../config/db", () => ({ query: jest.fn() }));

describe("socket member write guard", () => {
  beforeEach(() => jest.resetAllMocks());

  it("checks current access for every write on an existing connection", async () => {
    const socket = { request: { session: { passport: { user: { id: "user-1" } } } }, emit: jest.fn() } as unknown as Socket;
    const next = jest.fn();
    const guard = guardMemberSocketWrites(socket);
    (db.query as jest.Mock).mockResolvedValueOnce({ rows: [] });
    await guard([String(SocketEvents.TASK_NAME_CHANGE), JSON.stringify({ task_id: "task-1" })], next);
    expect(next).toHaveBeenCalledTimes(1);

    (db.query as jest.Mock).mockResolvedValueOnce({ rows: [{ team_id: "team-1" }] })
      .mockResolvedValueOnce({ rows: [{ team_id: "team-1" }] });
    const ack = jest.fn();
    await guard([String(SocketEvents.TASK_NAME_CHANGE), JSON.stringify({ task_id: "task-1" }), ack], next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith(expect.objectContaining({ error_code: "MEMBER_READ_ONLY", status: 403 }));

    (db.query as jest.Mock).mockResolvedValueOnce({ rows: [] });
    await guard([String(SocketEvents.TASK_NAME_CHANGE), JSON.stringify({ task_id: "task-1" })], next);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("allows read events without checking write access", async () => {
    const socket = { emit: jest.fn() } as unknown as Socket;
    const next = jest.fn();
    await guardMemberSocketWrites(socket)([String(SocketEvents.GET_TASK_PROGRESS), "task-1"], next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(db.query).not.toHaveBeenCalled();
  });
});
