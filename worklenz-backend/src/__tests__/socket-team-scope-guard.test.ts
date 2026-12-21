jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import db from "../config/db";
import { SocketEvents as E } from "../socket.io/events";
import { guardSocketTeamScope } from "../socket.io/team-scope-guard";

const query = db.query as jest.Mock;
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const TPL = "33333333-3333-4333-8333-333333333333";

function makeSocket(userId?: string) {
  return {
    emit: jest.fn(),
    request: { session: userId ? { passport: { user: { id: userId } } } : {} },
  } as any;
}

async function run(socket: any, event: string, body: unknown) {
  const next = jest.fn();
  await guardSocketTeamScope(socket)([event, JSON.stringify(body)], next);
  return next;
}

describe("guardSocketTeamScope", () => {
  beforeEach(() => query.mockReset());

  it("blocks staff events on a socket without a session", async () => {
    const socket = makeSocket();
    const next = await run(socket, String(E.PT_TASK_DESCRIPTION_CHANGE), { task_id: TPL });
    expect(next).not.toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith("error", expect.objectContaining({ status: 401 }));
  });

  it("lets a sessionless client-portal socket use chat events", async () => {
    const next = await run(makeSocket(), String(E.CHAT_JOIN), { chatId: "x" });
    expect(next).toHaveBeenCalled();
  });

  it("rejects a template task owned by another team", async () => {
    query
      .mockResolvedValueOnce({ rows: [{ team_id: T2 }] }) // owning team
      .mockResolvedValueOnce({ rows: [{ team_id: T1 }] }); // caller's teams
    const socket = makeSocket("user-1");
    const next = await run(socket, String(E.PT_TASK_DESCRIPTION_CHANGE), { task_id: TPL });
    expect(next).not.toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith("error", expect.objectContaining({ status: 403 }));
  });

  it("allows a template task owned by the caller's team", async () => {
    query
      .mockResolvedValueOnce({ rows: [{ team_id: T1 }] })
      .mockResolvedValueOnce({ rows: [{ team_id: T1 }] });
    const next = await run(makeSocket("user-1"), String(E.PT_TASK_DESCRIPTION_CHANGE), { task_id: TPL });
    expect(next).toHaveBeenCalled();
  });

  it("rejects when the referenced object does not exist", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const next = await run(makeSocket("user-1"), String(E.PT_CREATE_LABEL), { task_id: TPL, team_id: T2 });
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects an event with no resolvable target", async () => {
    const next = await run(makeSocket("user-1"), String(E.SCHEDULE_MEMBER_ALLOCATION_CREATE), {});
    expect(next).not.toHaveBeenCalled();
  });
});
