import { Server, Socket } from "socket.io";
import { on_chat_join, getChatRoomClientId } from "../socket.io/commands/client-portal/on-chat-join";
import { on_join_client_portal_room } from "../socket.io/commands/client-portal/on-join-client-portal-room";
import TokenService from "../services/token-service";
import { loadClientSubject } from "../services/client-portal-v2/subject";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../services/token-service", () => ({
  __esModule: true,
  default: { verifyClientToken: jest.fn(), hasOrganizationAccess: jest.fn() },
}));
jest.mock("../services/client-portal-v2/subject", () => ({ loadClientSubject: jest.fn() }));
jest.mock("../socket.io/authorization", () => ({ logUnauthorizedSocketAccess: jest.fn() }));
jest.mock("../socket.io/util", () => ({
  log_error: jest.fn(),
  log: jest.fn(),
  getLoggedInUserIdFromSocket: jest.fn(),
}));

const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const OTHER_CLIENT_ID = "99999999-2222-4333-8444-555555555555";
const TEAM_ID = "team-1";

const clientSocket = () => {
  const rooms = new Set<string>(["socket-1"]);
  return {
    id: "socket-1",
    rooms,
    join: jest.fn((room: string) => {
      rooms.add(room);
    }),
    leave: jest.fn(async (room: string) => {
      rooms.delete(room);
    }),
    emit: jest.fn(),
    to: jest.fn(() => ({ emit: jest.fn() })),
    handshake: { auth: {} },
    request: {},
    user: {
      id: "client-user-1",
      type: "client",
      clientId: CLIENT_ID,
      teamId: TEAM_ID,
      contactId: "contact-1",
      clientUserId: "client-user-1",
    } as Record<string, unknown> | undefined,
  };
};

/** A portal join whose token no longer identifies a contact, i.e. one that gets rejected. */
const rejectPortalJoin = (socket: ReturnType<typeof clientSocket>) => {
  jest.mocked(TokenService.verifyClientToken).mockReturnValue({
    clientId: CLIENT_ID,
    organizationId: TEAM_ID,
  } as ReturnType<typeof TokenService.verifyClientToken>);
  return on_join_client_portal_room({} as Server, socket as unknown as Socket, { type: "join", token: "t" });
};

describe("client chat access after the contact is revoked", () => {
  beforeEach(() => jest.clearAllMocks());

  it("does not join the chat room when a portal rejection runs while the access check awaits", async () => {
    const socket = clientSocket();
    type Subject = Awaited<ReturnType<typeof loadClientSubject>>;
    let finishSubjectLookup!: (value: Subject) => void;
    jest.mocked(loadClientSubject).mockImplementation(
      () => new Promise<Subject>(resolve => { finishSubjectLookup = resolve; }),
    );

    // The chat join starts and is waiting on the contact lookup, which still sees the contact as active.
    const pendingJoin = on_chat_join({} as Server, socket as unknown as Socket, { chatId: `client_${CLIENT_ID}` });
    await Promise.resolve();

    // Meanwhile the contact is revoked and the socket's portal join is rejected.
    await rejectPortalJoin(socket);
    expect(socket.user).toBeUndefined();

    finishSubjectLookup({ contactId: "contact-1" } as Subject);
    await pendingJoin;

    expect(socket.join).not.toHaveBeenCalled();
    expect([...socket.rooms].some(room => room.startsWith("chat_"))).toBe(false);
    expect(socket.emit).toHaveBeenCalledWith("chat:joined", expect.objectContaining({ success: false }));
  });

  it("still joins when the contact is active and nothing is revoked", async () => {
    const socket = clientSocket();
    jest.mocked(loadClientSubject).mockResolvedValue({ contactId: "contact-1" } as Awaited<ReturnType<typeof loadClientSubject>>);

    await on_chat_join({} as Server, socket as unknown as Socket, { chatId: `client_${CLIENT_ID}` });

    expect(socket.join).toHaveBeenCalledWith(`chat_client_${CLIENT_ID}`);
  });

  it("removes every form of the client's chat rooms on rejection and keeps other clients' rooms", async () => {
    const socket = clientSocket();
    const clientRooms = [
      `chat_client_${CLIENT_ID}`,
      `chat_client_${CLIENT_ID}-2026-12-07`,
      `chat_${CLIENT_ID}`,
      `chat_${CLIENT_ID}-2026-12-07`,
    ];
    const otherRoom = `chat_client_${OTHER_CLIENT_ID}-2026-12-07`;
    for (const room of [...clientRooms, otherRoom]) socket.rooms.add(room);

    await rejectPortalJoin(socket);

    for (const room of clientRooms) expect(socket.rooms.has(room)).toBe(false);
    expect(socket.rooms.has(otherRoom)).toBe(true);
  });

  it("recognizes the client of each chat room form", () => {
    expect(getChatRoomClientId(`chat_client_${CLIENT_ID}-2026-12-07`)).toBe(CLIENT_ID);
    expect(getChatRoomClientId(`chat_${CLIENT_ID.toUpperCase()}`)).toBe(CLIENT_ID);
    expect(getChatRoomClientId(`client_portal_client:${TEAM_ID}:${CLIENT_ID}`)).toBeUndefined();
    expect(getChatRoomClientId("chat_not-a-client")).toBeUndefined();
  });
});
