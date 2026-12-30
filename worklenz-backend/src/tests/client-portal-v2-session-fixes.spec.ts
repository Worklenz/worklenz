const mockTxQuery = jest.fn();
const mockRelease = jest.fn();

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/private-portal-files", () => ({
  __esModule: true,
  PORTAL_LINK_SECONDS: { client: 60, staff: 3600 },
  signPortalFile: jest.fn(async (key: string, name: string, seconds: number) => `https://signed.test/${key}?name=${name}&s=${seconds}`),
}));
jest.mock("../shared/email", () => ({
  __esModule: true,
  sendEmail: jest.fn(),
  sendEmailEnhanced: jest.fn(),
  EmailRequest: jest.fn(),
}));

import db from "../config/db";
import ClientPortalAuthController from "../controllers/client-portal/client-portal-auth-controller";
import ClientPortalAttachmentController from "../controllers/client-portal-attachment-controller";
import ClientSignInController from "../controllers/client-portal/v2/client-sign-in-controller";
import {
  deactivateOrganization,
  deleteOrganization,
} from "../services/client-portal-v2/organization-lifecycle.service";
import { legacySessionId } from "../services/client-portal-v2/legacy-session-id";
import { isLegacyTokenLive, upgradeLegacySession } from "../services/client-portal-v2/sessions.service";
import { authenticateClient } from "../middlewares/client-auth-middleware";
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
  it("joins only the session room and disconnects when session is revoked mid-join", async () => {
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
    expect(events.slice(0, 2)).toEqual([
      `join:${clientPortalSessionRoomName(SESSION_ID)}`,
      "check:session",
    ]);
    expect(socket.leave).toHaveBeenCalledWith(clientPortalSessionRoomName(SESSION_ID));
    expect(socket.join).not.toHaveBeenCalledWith(clientPortalLoginRoomName("login-1"));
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

  it("ClientSignInController.endAllSessions disconnects the ended sessions and sockets without one", async () => {
    const { io, disconnectSockets } = makeFakeIo();
    mockTxQuery.mockImplementation(async (sql: string) =>
      createQueryResult(/UPDATE client_user_sessions[\s\S]*RETURNING id/.test(sql) ? [{ id: SESSION_ID }, { id: "s-2" }] : [])
    );
    const req = Object.assign(createMockRequest(), {
      clientUserId: "login-1",
      clientSession: { id: SESSION_ID, authMethod: "otp" },
    });
    const res = createMockResponse();

    await ClientSignInController.endAllSessions(req as any, res as any, jest.fn());

    expect(res.statusCode).toBe(200);
    expect(io.in.mock.calls.map(([room]: [string]) => room)).toEqual([
      clientPortalSessionRoomName(SESSION_ID),
      clientPortalSessionRoomName("s-2"),
      clientPortalLoginRoomName("login-1"),
    ]);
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
      );
    mockTxQuery.mockImplementation(async (sql: string) =>
      createQueryResult(/signed_out_all_at/.test(sql) ? [{ signed_out_all_at: cutoff }] : [])
    );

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

describe("giving a token from before sessions existed its session", () => {
  const claims = { clientUserId: "login-1", clientId: "client-1", organizationId: "team-1", iat: 1000 };
  const statements = () => mockTxQuery.mock.calls.map(([sql]) => String(sql));

  it("locks the login from the sign-out check to the insert", async () => {
    mockTxQuery.mockImplementation(async (sql: string) =>
      createQueryResult(/INSERT INTO client_user_sessions/.test(sql) ? [{ id: SESSION_ID }] : [{ signed_out_all_at: null }])
    );
    await expect(upgradeLegacySession(claims)).resolves.toEqual({ id: SESSION_ID, authMethod: "otp" });
    expect(statements()[0]).toBe("BEGIN");
    expect(statements()[1]).toMatch(/signed_out_all_at FROM client_users WHERE id = \$1 FOR UPDATE/);
    expect(statements()[2]).toMatch(/INSERT INTO client_user_sessions/);
    expect(statements()[3]).toBe("COMMIT");
  });

  it("derives the session from the token, so replaying it adds no rows and cannot restart an ended one", async () => {
    mockTxQuery.mockImplementation(async (sql: string) =>
      createQueryResult(/INSERT INTO client_user_sessions/.test(sql) ? [] : [{ signed_out_all_at: null }])
    );
    await expect(upgradeLegacySession(claims)).rejects.toMatchObject({ status: 401, code: "SESSION_ENDED" });
    const [sql, params] = mockTxQuery.mock.calls.find(([text]) => /INSERT INTO client_user_sessions/.test(String(text)))!;
    expect(String(sql)).toMatch(/ON CONFLICT \(id\) DO UPDATE[\s\S]*revoked_at IS NULL/);
    expect(params[0]).toBe(legacySessionId(claims));
  });

  it("gives every token its own valid session id", () => {
    const id = legacySessionId(claims);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(legacySessionId({ ...claims })).toBe(id);
    expect(legacySessionId({ ...claims, iat: 1001 })).not.toBe(id);
    expect(legacySessionId({ ...claims, clientUserId: "login-2" })).not.toBe(id);
  });

  it("stops accepting the token itself once its session was ended", async () => {
    mockedQuery.mockResolvedValueOnce(createQueryResult([{ session_ended: true, signed_out_all_at: null }]));
    await expect(isLegacyTokenLive(db as any, claims)).resolves.toBe(false);
    expect(mockedQuery.mock.calls.at(-1)![1]).toEqual(["login-1", legacySessionId(claims)]);
  });

  it("puts its socket in the rooms of the login and of that session", async () => {
    mockedQuery.mockResolvedValueOnce(createQueryResult([{ session_ended: false, signed_out_all_at: null }]));
    const socket = { join: jest.fn(), leave: jest.fn(), disconnect: jest.fn() } as any;
    await expect(bindClientSocketRooms(socket, claims)).resolves.toBe(true);
    expect(socket.join.mock.calls.map(([room]: [string]) => room)).toEqual([
      clientPortalLoginRoomName("login-1"),
      clientPortalSessionRoomName(legacySessionId(claims)),
    ]);
  });

  it("creates no session once the person has signed out everywhere", async () => {
    mockTxQuery.mockResolvedValue(createQueryResult([{ signed_out_all_at: new Date(2_000_000) }]));
    await expect(upgradeLegacySession(claims)).rejects.toMatchObject({ status: 401, code: "SESSION_ENDED" });
    expect(statements().some(sql => /INSERT INTO client_user_sessions/.test(sql))).toBe(false);
  });

  it("switching organization goes through the same check", async () => {
    jest.spyOn(TokenService, "loadClientUserOrganizations").mockResolvedValue([
      { id: "o", name: "T", teamId: "team-2", clientId: "client-2", isDefault: true },
    ]);
    mockTxQuery.mockResolvedValue(createQueryResult([{ signed_out_all_at: new Date(2_000_000) }]));
    const req = Object.assign(createMockRequest({ body: { organizationId: "team-2" } }), {
      clientUserId: "login-1",
      clientSession: null,
      clientTokenClaims: claims,
    });
    const res = createMockResponse();
    await ClientPortalAuthController.switchOrganization(req as any, res as any);
    expect(res.statusCode).toBe(401);
    expect(res.body.body).toEqual({ code: "SESSION_ENDED" });
    jest.restoreAllMocks();
  });
});

describe("a database failure is not a bad sign-in", () => {
  beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(TokenService, "verifyClientToken").mockReturnValue({
      clientId: "client-1", organizationId: "team-1", clientUserId: "login-1", email: "a@b.co", permissions: [], type: "client",
    });
    mockedQuery.mockRejectedValue(new Error("connection lost"));
  });
  afterEach(() => jest.restoreAllMocks());

  it("answers 503 to a refresh", async () => {
    const res = createMockResponse();
    await ClientPortalAuthController.refreshClientToken(createMockRequest({ body: { token: "t" } }) as any, res as any);
    expect(res.statusCode).toBe(503);
  });

  it("answers 503 to any signed-in request", async () => {
    const res = createMockResponse();
    const next = jest.fn();
    await authenticateClient(createMockRequest({ headers: { "x-client-token": "t" } }) as any, res as any, next);
    expect(res.statusCode).toBe(503);
    expect(next).not.toHaveBeenCalled();
  });
});

describe("uploading payment proof", () => {
  it("asks a shared-link session for an email code before anything is stored", async () => {
    const req = Object.assign(
      createMockRequest({ body: { purpose: "payment_proof", fileName: "a.png", fileType: "image/png", fileData: "data:image/png;base64,AA==" } }),
      { clientId: "client-1", organizationId: "team-1", clientSession: { id: SESSION_ID, authMethod: "link" } }
    );
    const res = createMockResponse();
    await ClientPortalAttachmentController.uploadFile(req as any, res as any);
    expect(res.statusCode).toBe(403);
    expect(res.body.body).toEqual({ code: "STEP_UP_REQUIRED" });
    expect(mockedQuery).not.toHaveBeenCalled();
  });
});

describe("payment proofs in the attachment routes", () => {
  const ATTACHMENT_ID = "a-1";
  const request = (seesBilling: boolean) =>
    Object.assign(createMockRequest({ params: { attachmentId: ATTACHMENT_ID, requestId: "r-1" }, query: {} }), {
      clientId: "client-1",
      organizationId: "team-1",
      clientSubject: { role: "member", canApprove: true, seesBilling },
    }) as any;
  const HIDES_PROOFS = /AND NOT \(COALESCE\(a\.purpose, ''\) = 'payment_proof' OR EXISTS/;
  const attachmentSql = () =>
    mockedQuery.mock.calls.map(([sql]) => String(sql)).filter(sql => /FROM client_portal_attachments/.test(sql));

  it.each(["getAttachment", "getUnlinkedAttachments", "getRequestAttachments", "deleteAttachment"] as const)(
    "%s leaves them out only for people without billing access",
    async method => {
      mockedQuery.mockImplementation(async (sql: string) =>
        createQueryResult(/FROM client_portal_requests/.test(sql) ? [{ id: "r-1" }] : [])
      );
      await ClientPortalAttachmentController[method](request(false), createMockResponse() as any);
      await ClientPortalAttachmentController[method](request(true), createMockResponse() as any);
      const [withoutBilling, withBilling] = attachmentSql();
      expect(withoutBilling).toMatch(HIDES_PROOFS);
      expect(withBilling).not.toMatch(HIDES_PROOFS);
    }
  );

  it.each(["getAttachment", "getUnlinkedAttachments", "getRequestAttachments"] as const)(
    "%s returns a signed link instead of the file's address",
    async method => {
      const key = "prod/organizations/team-1/client-portal/general/client-1/a.pdf";
      mockedQuery.mockResolvedValue(
        createQueryResult([{ id: ATTACHMENT_ID, original_name: "Brief.pdf", storage_key: key, file_url: `https://files.test/${key}` }])
      );
      const res = createMockResponse();
      await ClientPortalAttachmentController[method](request(true), res as any);
      const [attachment] = [res.body.body].flat();
      expect(attachment.url).toBe(`https://signed.test/${key}?name=Brief.pdf&s=60`);
      expect(JSON.stringify(res.body)).not.toContain("files.test");
      expect(attachment).not.toHaveProperty("storage_key");
    }
  );

  it("refuses to delete one, even for people with billing access", async () => {
    mockedQuery.mockResolvedValue(
      createQueryResult([{ id: ATTACHMENT_ID, storage_key: "k", request_id: null, is_payment_proof: true }])
    );
    const res = createMockResponse();
    await ClientPortalAttachmentController.deleteAttachment(request(true), res as any);
    expect(res.statusCode).toBe(409);
    expect(res.body.body).toEqual({ code: "PAYMENT_PROOF_LOCKED" });
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });

  it("keeps the file when it is sent as a proof while it is being deleted", async () => {
    mockedQuery.mockImplementation(async (sql: string) =>
      createQueryResult(/^\s*SELECT/.test(sql) ? [{ id: ATTACHMENT_ID, storage_key: "k", request_id: null, is_payment_proof: false }] : [])
    );
    const res = createMockResponse();
    await ClientPortalAttachmentController.deleteAttachment(request(true), res as any);
    expect(res.statusCode).toBe(409);
    expect(String(mockedQuery.mock.calls[1][0])).toMatch(/purpose <> 'payment_proof'\s+RETURNING id/);
  });
});
