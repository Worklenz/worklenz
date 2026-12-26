const mockTxQuery = jest.fn();
const mockRelease = jest.fn();

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/email", () => ({
  __esModule: true,
  sendEmail: jest.fn(),
  sendEmailEnhanced: jest.fn(),
  EmailRequest: jest.fn(),
}));

import db from "../config/db";
import ClientPortalAuthController from "../controllers/client-portal/client-portal-auth-controller";
import ClientSignInController from "../controllers/client-portal/v2/client-sign-in-controller";
import {
  deactivateOrganization,
  deleteOrganization,
} from "../services/client-portal-v2/organization-lifecycle.service";
import TokenService from "../services/token-service";
import { IO } from "../shared/io";
import { bindClientSocketRooms } from "../socket.io/client-handshake-auth";
import {
  clientPortalLoginRoomName,
  clientPortalSessionRoomName,
} from "../socket.io/client-portal-room";
import { createQueryResult } from "./utils/db-mock";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const mockedQuery = db.query as jest.Mock;
const mockedConnect = (db.pool as any).connect as jest.Mock;

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  mockedQuery.mockReset();
  mockTxQuery.mockReset();
  mockRelease.mockReset();
  mockedConnect.mockReset();
  mockedConnect.mockResolvedValue({ query: mockTxQuery, release: mockRelease });
  mockedQuery.mockResolvedValue(createQueryResult([]));
  mockTxQuery.mockResolvedValue(createQueryResult([]));
});

describe("TokenService Queryable loaders", () => {
  it("propagates errors from loadClientUserOrganizations while getClientUserOrganizations returns []", async () => {
    const err = new Error("pool exhausted");
    const tx = { query: jest.fn().mockRejectedValue(err) };
    jest.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(TokenService.loadClientUserOrganizations("login-1", tx)).rejects.toBe(err);
    await expect(TokenService.getClientUserOrganizations("login-1", tx)).resolves.toEqual([]);
    expect(tx.query).toHaveBeenCalledTimes(2);
    jest.restoreAllMocks();
  });

  it("propagates errors from loadClientPermissions and recordOrganizationAccess", async () => {
    const err = new Error("query failed");
    const tx = { query: jest.fn().mockRejectedValue(err) };

    await expect(TokenService.loadClientPermissions("client-1", tx)).rejects.toBe(err);
    await expect(TokenService.recordOrganizationAccess("login-1", "team-1", tx)).rejects.toBe(err);
    expect(tx.query).toHaveBeenCalledTimes(2);
  });
});

describe("bindClientSocketRooms", () => {
  it("joins login and session rooms and disconnects when session is revoked mid-join", async () => {
    const events: string[] = [];
    const socket = {
      join: jest.fn(async (room: string) => {
        events.push(`join:${room}`);
      }),
      leave: jest.fn(async (room: string) => {
        events.push(`leave:${room}`);
      }),
      disconnect: jest.fn(),
    } as any;
    mockedQuery.mockImplementation(async (sql: string) => {
      if (String(sql).includes("client_user_sessions")) {
        events.push("check:session");
        return createQueryResult([]);
      }
      return createQueryResult([]);
    });

    const ok = await bindClientSocketRooms(socket, {
      clientUserId: "login-1",
      clientId: "client-1",
      organizationId: "team-1",
      sessionId: SESSION_ID,
    });

    expect(ok).toBe(false);
    expect(events.slice(0, 3)).toEqual([
      `join:${clientPortalLoginRoomName("login-1")}`,
      `join:${clientPortalSessionRoomName(SESSION_ID)}`,
      "check:session",
    ]);
    expect(socket.leave).toHaveBeenCalledWith(clientPortalSessionRoomName(SESSION_ID));
    expect(socket.leave).toHaveBeenCalledWith(clientPortalLoginRoomName("login-1"));
    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });
});

describe("session-ending endpoints disconnect live sockets", () => {
  const makeFakeIo = () => {
    const disconnectSockets = jest.fn();
    const io = { in: jest.fn(() => ({ disconnectSockets })) } as any;
    jest.spyOn(IO, "getInstance").mockReturnValue(io);
    return { io, disconnectSockets };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("ClientSignInController.endSession disconnects only the ended session room", async () => {
    const { io, disconnectSockets } = makeFakeIo();
    mockedQuery.mockResolvedValueOnce(createQueryResult([{ id: SESSION_ID }]));
    const req = Object.assign(createMockRequest({ params: { sessionId: SESSION_ID } }), {
      clientUserId: "login-1",
      clientSession: { id: "other-session", authMethod: "otp" },
    });
    const res = createMockResponse();

    await ClientSignInController.endSession(req as any, res as any, jest.fn());

    expect(res.statusCode).toBe(200);
    expect(io.in).toHaveBeenCalledTimes(1);
    expect(io.in).toHaveBeenCalledWith(clientPortalSessionRoomName(SESSION_ID));
    expect(disconnectSockets).toHaveBeenCalledWith(true);
  });

  it("ClientSignInController.endAllSessions disconnects the login room", async () => {
    const { io, disconnectSockets } = makeFakeIo();
    const req = Object.assign(createMockRequest(), {
      clientUserId: "login-1",
      clientSession: { id: SESSION_ID, authMethod: "otp" },
    });
    const res = createMockResponse();

    await ClientSignInController.endAllSessions(req as any, res as any, jest.fn());

    expect(res.statusCode).toBe(200);
    expect(io.in).toHaveBeenCalledTimes(1);
    expect(io.in).toHaveBeenCalledWith(clientPortalLoginRoomName("login-1"));
    expect(disconnectSockets).toHaveBeenCalledWith(true);
  });

  it("ClientPortalAuthController.clientLogout disconnects the ended session room", async () => {
    const { io, disconnectSockets } = makeFakeIo();
    mockedQuery.mockResolvedValueOnce(createQueryResult([{ id: SESSION_ID }]));
    const req = Object.assign(createMockRequest(), {
      clientUserId: "login-1",
      clientSession: { id: SESSION_ID, authMethod: "otp" },
    });
    const res = createMockResponse();

    await ClientPortalAuthController.clientLogout(req as any, res as any);

    expect(res.statusCode).toBe(200);
    expect(io.in).toHaveBeenCalledWith(clientPortalSessionRoomName(SESSION_ID));
    expect(disconnectSockets).toHaveBeenCalledWith(true);
  });

  it("ClientPortalAuthController.refreshClientToken refuses legacy tokens issued at or before signed_out_all_at", async () => {
    const cutoff = new Date("2026-12-25T10:00:00.900Z");
    const cutoffSec = Math.floor(cutoff.getTime() / 1000);
    jest.spyOn(TokenService, "verifyClientToken").mockReturnValue({
      clientId: "client-1",
      organizationId: "team-1",
      clientUserId: "login-1",
      email: "a@b.co",
      permissions: [],
      type: "client",
      iat: cutoffSec,
    });
    mockedQuery
      .mockResolvedValueOnce(createQueryResult([{ login_status: "active", is_disabled: false }]))
      .mockResolvedValueOnce(
        createQueryResult([
          {
            contact_id: "cc-1",
            client_id: "client-1",
            team_id: "team-1",
            role: "member",
            name: "Alex",
            email: "a@b.co",
            client_user_id: "login-1",
          },
        ])
      )
      .mockResolvedValueOnce(createQueryResult([{ signed_out_all_at: cutoff }]));

    const req = createMockRequest({ body: { token: "legacy.jwt" } });
    const res = createMockResponse();

    await ClientPortalAuthController.refreshClientToken(req as any, res as any);

    expect(res.statusCode).toBe(401);
    expect(res.body.body).toEqual({ code: "SESSION_ENDED" });
  });

  it("deleteOrganization and deactivateOrganization disconnect revoked link sessions after COMMIT", async () => {
    const { io, disconnectSockets } = makeFakeIo();
    const staff = { side: "internal" as const, name: "Kasun", userId: "user-1" };

    const stubOrgTx = (revokedIds: string[]) =>
      mockTxQuery.mockImplementation(async (sql: string) => {
        const text = String(sql);
        if (/FOR UPDATE/.test(text)) {
          return createQueryResult([
            { id: "client-1", name: "Brandbase", display_name: "Brandbase", status: "active", deleted_at: null },
          ]);
        }
        if (/LEFT JOIN LATERAL/.test(text)) {
          return createQueryResult([
            {
              id: "client-1", display_name: "Brandbase", client_status: "active", deleted_at: null, purge_on: null,
              total_users: 1, active_users: 1, invited_users: 0, deactivated_users: 0, portal_projects: 1,
              awaiting_client: 0, awaiting_approvals: 0, awaiting_change_requests: 0, outstanding: [],
            },
          ]);
        }
        if (/UPDATE clients SET deleted_at/.test(text)) {
          return createQueryResult(
            [{ deleted_at: new Date("2026-10-01T00:00:00Z"), purge_on: new Date("2026-10-31T00:00:00Z") }],
            1
          );
        }
        if (/UPDATE client_user_sessions SET revoked_at[\s\S]*RETURNING id/.test(text)) {
          return createQueryResult(revokedIds.map(id => ({ id })));
        }
        return createQueryResult([]);
      });

    stubOrgTx(["link-s1"]);
    await deleteOrganization({ teamId: "team-1", organizationId: "client-1", actor: staff });
    let commitIdx = mockTxQuery.mock.calls.findIndex(([sql]) => /^COMMIT$/.test(String(sql)));
    expect(mockTxQuery.mock.invocationCallOrder[commitIdx]).toBeLessThan(io.in.mock.invocationCallOrder[0]);
    expect(io.in).toHaveBeenCalledWith(clientPortalSessionRoomName("link-s1"));

    mockTxQuery.mockReset();
    io.in.mockClear();
    disconnectSockets.mockClear();
    stubOrgTx(["link-s2"]);
    mockedQuery.mockResolvedValue(
      createQueryResult([
        {
          id: "client-1", display_name: "Brandbase", client_status: "active", deleted_at: null, purge_on: null,
          total_users: 1, active_users: 1, invited_users: 0, deactivated_users: 0, portal_projects: 1,
          awaiting_client: 0, awaiting_approvals: 0, awaiting_change_requests: 0, outstanding: [],
        },
      ])
    );
    await deactivateOrganization({ teamId: "team-1", organizationId: "client-1", actor: staff });
    commitIdx = mockTxQuery.mock.calls.findIndex(([sql]) => /^COMMIT$/.test(String(sql)));
    expect(mockTxQuery.mock.invocationCallOrder[commitIdx]).toBeLessThan(io.in.mock.invocationCallOrder[0]);
    expect(io.in).toHaveBeenCalledWith(clientPortalSessionRoomName("link-s2"));
    expect(disconnectSockets).toHaveBeenCalledWith(true);
  });
});
