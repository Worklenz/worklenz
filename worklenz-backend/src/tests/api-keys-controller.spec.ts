jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));
jest.mock("../services/audit-log.service", () => ({
  actorFromSessionUser: jest.fn((user: any) => ({ userId: user.id, name: user.name || user.email || "User" })),
  logAuditEvent: jest.fn(),
}));
jest.mock("../shared/entitlements/gates", () => ({
  canUseFeature: jest.fn(() => true),
}));

import db from "../config/db";
import ApiKeysController from "../controllers/api-keys-controller";
import { PUBLIC_API_KEY_PREFIX } from "../public-api/config";
import { hashToken } from "../mcp/tokens";
import { logAuditEvent } from "../services/audit-log.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";
import { canUseFeature } from "../shared/entitlements/gates";
import { createQueryResult } from "./utils/db-mock";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedAudit = logAuditEvent as jest.Mock;
const mockedCanUseFeature = canUseFeature as jest.Mock;

const KEY_ID = "11111111-1111-4111-8111-111111111111";

const ownerUser = {
  id: "u-1",
  name: "Alice",
  email: "alice@example.com",
  team_id: "t-1",
  organization_id: "o-1",
  owner: true,
  is_admin: true,
  is_guest: false,
  role_name: "Owner",
};

const memberUser = {
  id: "u-2",
  name: "Bob",
  email: "bob@example.com",
  team_id: "t-1",
  organization_id: "o-1",
  owner: false,
  is_admin: false,
  is_guest: false,
  role_name: "Member",
};

const guestUser = {
  ...memberUser,
  id: "u-3",
  is_guest: true,
};

describe("ApiKeysController", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedCanUseFeature.mockReturnValue(true);
  });

  it("creates an API key, returns the raw key once, stores only SHA-256 hash, and logs audit event without secret", async () => {
    mockedDb.query.mockImplementationOnce(async (_sql: string, params: unknown[]) =>
      createQueryResult([
        {
          id: KEY_ID,
          name: "Zapier",
          key_prefix: params[4],
          scopes: params[6],
          expires_at: null,
          last_used_at: null,
          revoked_at: null,
          created_at: new Date("2026-12-31T08:00:00.000Z"),
        },
      ])
    );

    const req = createMockRequest({ user: ownerUser, body: { name: "Zapier", scopes: ["read", "write"] } });
    const res = createMockResponse();
    await ApiKeysController.create(req, res);

    expect(res.statusCode).toBe(201);
    const created = res.body.body;
    expect(created.key.startsWith(PUBLIC_API_KEY_PREFIX)).toBe(true);
    expect(created.key_hash).toBeUndefined();

    const [, insertParams] = mockedDb.query.mock.calls[0] as [string, unknown[]];
    expect(insertParams[5]).toBe(hashToken(created.key));
    expect(insertParams[5]).not.toBe(created.key);

    expect(mockedAudit).toHaveBeenCalledTimes(1);
    const auditCall = mockedAudit.mock.calls[0][0];
    expect(auditCall.eventType).toBe(AUDIT_EVENT_TYPE.API_KEY_CREATED.id);
    expect(JSON.stringify(auditCall)).not.toContain(created.key);
    expect(JSON.stringify(auditCall)).not.toContain(hashToken(created.key));
  });

  it("refuses guests on create, listOwn, listTeam, and revoke", async () => {
    for (const handler of [
      ApiKeysController.create,
      ApiKeysController.listOwn,
      ApiKeysController.listTeam,
      ApiKeysController.revoke,
    ]) {
      const req = createMockRequest({ user: guestUser, params: { id: KEY_ID }, body: { name: "x", scopes: ["read"] } });
      const res = createMockResponse();
      await handler(req, res);
      expect(res.statusCode).toBe(403);
      expect(res.body.body.code).toBe("guest_not_allowed");
    }
    expect(mockedDb.query).not.toHaveBeenCalled();
  });

  it("refuses create when plan does not include public_api", async () => {
    mockedCanUseFeature.mockReturnValue(false);
    const req = createMockRequest({ user: ownerUser, body: { name: "Key", scopes: ["read"] } });
    const res = createMockResponse();
    await ApiKeysController.create(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.body.code).toBe("plan_required");
  });

  it("rejects invalid create payloads (past expiry, empty scopes, unknown fields)", async () => {
    for (const body of [
      { name: "Bad", scopes: [] },
      { name: "Bad", scopes: ["read"], extra: true },
      { name: "Bad", scopes: ["read"], expires_at: "2020-01-01T00:00:00.000Z" },
    ]) {
      const req = createMockRequest({ user: ownerUser, body });
      const res = createMockResponse();
      await ApiKeysController.create(req, res);
      expect(res.statusCode).toBe(400);
    }
  });

  it("lists own keys without key or key_hash", async () => {
    mockedDb.query.mockResolvedValueOnce(
      createQueryResult([
        {
          id: KEY_ID,
          name: "Mine",
          key_prefix: "wlz_pat_abcd",
          scopes: ["read"],
          expires_at: null,
          last_used_at: null,
          revoked_at: null,
          created_at: new Date("2026-12-31T08:00:00.000Z"),
        },
      ])
    );

    const req = createMockRequest({ user: memberUser });
    const res = createMockResponse();
    await ApiKeysController.listOwn(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.body[0].key).toBeUndefined();
    expect(res.body.body[0].key_hash).toBeUndefined();
    const [sql, params] = mockedDb.query.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain("key_hash");
    expect(params).toEqual(["u-2", "t-1"]);
  });

  it("allows only owners and admins to list all team keys", async () => {
    const memberReq = createMockRequest({ user: memberUser });
    const memberRes = createMockResponse();
    await ApiKeysController.listTeam(memberReq, memberRes);
    expect(memberRes.statusCode).toBe(403);

    mockedDb.query.mockResolvedValueOnce(createQueryResult([]));
    const ownerReq = createMockRequest({ user: ownerUser });
    const ownerRes = createMockResponse();
    await ApiKeysController.listTeam(ownerReq, ownerRes);
    expect(ownerRes.statusCode).toBe(200);
    const [sql, params] = mockedDb.query.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain("key_hash");
    expect(params).toEqual(["t-1", "u-1"]);
  });

  it("revokes own key for member and any team key for admin, recording audit event", async () => {
    mockedDb.query.mockResolvedValueOnce(
      createQueryResult([{ id: KEY_ID, name: "Zapier", key_prefix: "wlz_pat_abcd", user_id: "u-2" }])
    );
    const req = createMockRequest({ user: ownerUser, params: { id: KEY_ID } });
    const res = createMockResponse();
    await ApiKeysController.revoke(req, res);

    expect(res.statusCode).toBe(200);
    const [, params] = mockedDb.query.mock.calls[0] as [string, unknown[]];
    expect(params).toEqual([KEY_ID, "u-1", "t-1", true]);
    expect(mockedAudit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: AUDIT_EVENT_TYPE.API_KEY_REVOKED.id })
    );

    mockedDb.query.mockResolvedValueOnce(createQueryResult([]));
    const notFoundRes = createMockResponse();
    await ApiKeysController.revoke(createMockRequest({ user: memberUser, params: { id: KEY_ID } }), notFoundRes);
    expect(notFoundRes.statusCode).toBe(404);
    expect((mockedDb.query.mock.calls[1] as [string, unknown[]])[1]).toEqual([KEY_ID, "u-2", "t-1", false]);
  });
});
