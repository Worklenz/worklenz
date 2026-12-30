jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
  },
}));

jest.mock("../services/token-service", () => ({
  __esModule: true,
  default: {
    verifyClientToken: jest.fn(),
    getClientPermissions: jest.fn(),
    hasOrganizationAccess: jest.fn(),
  },
}));

import db from "../config/db";
import TokenService from "../services/token-service";
import {
  authenticateClient,
  requireClientPermission,
  AuthenticatedClientRequest,
} from "../middlewares/client-auth-middleware";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedTokenService = TokenService as jest.Mocked<typeof TokenService>;

describe("client-auth-middleware", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("authenticateClient", () => {
    it("returns 401 if client token is missing", async () => {
      const req = createMockRequest({
        headers: {},
        query: {},
      });
      const res = createMockResponse();
      const next = jest.fn();

      await authenticateClient(req, res, next);

      expect(res.statusCode).toBe(401);
      expect(res.body.message).toContain("Client token is required");
      expect(next).not.toHaveBeenCalled();
    });

    it("returns 401 if token is invalid or expired", async () => {
      const req = createMockRequest({
        headers: { "x-client-token": "invalid-token" },
      });
      const res = createMockResponse();
      const next = jest.fn();

      mockedTokenService.verifyClientToken.mockReturnValue(null as any);

      await authenticateClient(req, res, next);

      expect(res.statusCode).toBe(401);
      expect(res.body.message).toContain("Invalid or expired client token");
      expect(next).not.toHaveBeenCalled();
    });

    it("ends the session (403 ACCESS_REVOKED, not a 404) if the client record no longer exists", async () => {
      const req = createMockRequest({
        headers: { "x-client-token": "valid-token" },
      });
      const res = createMockResponse();
      const next = jest.fn();

      mockedTokenService.verifyClientToken.mockReturnValue({
        clientId: "client-123",
        organizationId: "org-456",
        email: "client@test.com",
        permissions: [],
        type: "client",
      });

      mockedDb.query.mockResolvedValueOnce(createQueryResult([]));

      await authenticateClient(req, res, next);

      expect(res.statusCode).toBe(403);
      expect(res.body.body).toEqual({ code: "ACCESS_REVOKED", reason: "organization_unavailable" });
      expect(res.body.message).toContain("no longer available");
      expect(next).not.toHaveBeenCalled();
    });

    it("ends the session the same way if the client was deleted", async () => {
      const req = createMockRequest({ headers: { "x-client-token": "valid-token" } });
      const res = createMockResponse();
      const next = jest.fn();

      mockedTokenService.verifyClientToken.mockReturnValue({
        clientId: "client-123",
        organizationId: "org-456",
        email: "client@test.com",
        permissions: [],
        type: "client",
      });

      mockedDb.query.mockResolvedValueOnce(
        createQueryResult([{ client_status: "active", client_deleted_at: new Date(), portal_access_active: true }])
      );

      await authenticateClient(req, res, next);

      expect(res.statusCode).toBe(403);
      expect(res.body.body).toMatchObject({ code: "ACCESS_REVOKED", reason: "organization_unavailable" });
      expect(next).not.toHaveBeenCalled();
    });

    it("returns 403 if client is inactive", async () => {
      const req = createMockRequest({
        headers: { "x-client-token": "valid-token" },
      });
      const res = createMockResponse();
      const next = jest.fn();

      mockedTokenService.verifyClientToken.mockReturnValue({
        clientId: "client-123",
        organizationId: "org-456",
        email: "client@test.com",
        permissions: [],
        type: "client",
      });

      mockedDb.query.mockResolvedValueOnce(
        createQueryResult([{ client_status: "inactive", portal_access_active: true }])
      );

      await authenticateClient(req, res, next);

      expect(res.statusCode).toBe(403);
      expect(res.body.message).toContain("Client account is deactivated");
      expect(next).not.toHaveBeenCalled();
    });

    it("returns 403 if portal access is explicitly disabled", async () => {
      const req = createMockRequest({
        headers: { "x-client-token": "valid-token" },
      });
      const res = createMockResponse();
      const next = jest.fn();

      mockedTokenService.verifyClientToken.mockReturnValue({
        clientId: "client-123",
        organizationId: "org-456",
        email: "client@test.com",
        permissions: [],
        type: "client",
      });

      mockedDb.query.mockResolvedValueOnce(
        createQueryResult([{ client_status: "active", portal_access_active: false }])
      );

      await authenticateClient(req, res, next);

      expect(res.statusCode).toBe(403);
      expect(res.body.message).toContain("Portal access is disabled");
      expect(next).not.toHaveBeenCalled();
    });

    it("successfully populates client data on request when valid", async () => {
      const req = createMockRequest({
        headers: { "x-client-token": "valid-token" },
      });
      const res = createMockResponse();
      const next = jest.fn();

      mockedTokenService.verifyClientToken.mockReturnValue({
        clientId: "client-123",
        organizationId: "org-456",
        email: "client@test.com",
        permissions: ["read:invoices", "read:projects"],
        type: "client",
      });

      mockedDb.query.mockResolvedValueOnce(
        createQueryResult([{ client_status: "active", portal_access_active: true }])
      );

      mockedTokenService.getClientPermissions.mockResolvedValueOnce([
        "read:invoices",
        "read:projects",
      ]);

      await authenticateClient(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(req.clientId).toBe("client-123");
      expect(req.organizationId).toBe("org-456");
      expect(req.clientEmail).toBe("client@test.com");
      expect(req.clientAccess.canViewInvoices).toBe(true);
      expect(req.clientAccess.canViewProjects).toBe(true);
      expect(req.clientAccess.canViewServices).toBe(false);
    });

    describe("per-request check of the signed-in person", () => {
      const withLogin = () => {
        mockedTokenService.verifyClientToken.mockReturnValue({
          clientId: "client-123",
          organizationId: "org-456",
          clientUserId: "login-1",
          email: "client@test.com",
          permissions: [],
          type: "client",
        });
        mockedTokenService.hasOrganizationAccess.mockResolvedValue(true);
        mockedTokenService.getClientPermissions.mockResolvedValue([]);
        mockedDb.query.mockResolvedValueOnce(
          createQueryResult([{ client_status: "active", portal_access_active: true }])
        );
      };

      it("returns 403 when an admin has disabled this company user", async () => {
        const req = createMockRequest({ headers: { "x-client-token": "valid-token" } });
        const res = createMockResponse();
        const next = jest.fn();

        withLogin();
        mockedDb.query.mockResolvedValueOnce(
          createQueryResult([{ login_status: "active", is_disabled: true }])
        );

        await authenticateClient(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.message).toContain("disabled");
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 401 when the login row has been removed", async () => {
        const req = createMockRequest({ headers: { "x-client-token": "valid-token" } });
        const res = createMockResponse();
        const next = jest.fn();

        withLogin();
        mockedDb.query.mockResolvedValueOnce(createQueryResult([]));

        await authenticateClient(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(next).not.toHaveBeenCalled();
      });

      it("returns 403 when the login itself is no longer active", async () => {
        const req = createMockRequest({ headers: { "x-client-token": "valid-token" } });
        const res = createMockResponse();
        const next = jest.fn();

        withLogin();
        mockedDb.query.mockResolvedValueOnce(
          createQueryResult([{ login_status: "inactive", is_disabled: false }])
        );

        await authenticateClient(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(next).not.toHaveBeenCalled();
      });

      /** The row `loadClientSubject` returns: this person is still an Active company user of the client. */
      const activeContact = () =>
        mockedDb.query.mockResolvedValueOnce(
          createQueryResult([
            {
              contact_id: "cc-1",
              client_id: "client-123",
              team_id: "org-456",
              role: "member",
              name: "Client User",
              email: "client@test.com",
              client_user_id: "login-1",
            },
          ])
        );

      it("lets an active, enabled company user through", async () => {
        const req = createMockRequest({ headers: { "x-client-token": "valid-token" } });
        const res = createMockResponse();
        const next = jest.fn();

        withLogin();
        mockedDb.query.mockResolvedValueOnce(
          createQueryResult([{ login_status: "active", is_disabled: false }])
        );
        activeContact();
        mockedDb.query.mockResolvedValueOnce(createQueryResult([{ signed_out_all_at: null }]));

        await authenticateClient(req, res, next);

        expect(next).toHaveBeenCalled();
        expect(req.clientUserId).toBe("login-1");
      });

      it("refuses a legacy token issued at or before signed_out_all_at, allows newer ones, and ignores it for session tokens", async () => {
        const cutoff = new Date("2026-12-25T10:00:00.800Z");
        const cutoffSec = Math.floor(cutoff.getTime() / 1000);

        const runWith = async (payloadOverrides: Record<string, unknown>, queryRows: unknown[]) => {
          jest.clearAllMocks();
          mockedTokenService.verifyClientToken.mockReturnValue({
            clientId: "client-123",
            organizationId: "org-456",
            clientUserId: "login-1",
            email: "client@test.com",
            permissions: [],
            type: "client",
            ...payloadOverrides,
          });
          mockedTokenService.hasOrganizationAccess.mockResolvedValue(true);
          mockedTokenService.getClientPermissions.mockResolvedValue([]);
          mockedDb.query
            .mockResolvedValueOnce(createQueryResult([{ client_status: "active", portal_access_active: true }]))
            .mockResolvedValueOnce(createQueryResult([{ login_status: "active", is_disabled: false }]));
          activeContact();
          mockedDb.query.mockResolvedValueOnce(createQueryResult(queryRows as any[]));
          const req = createMockRequest({ headers: { "x-client-token": "valid-token" } });
          const res = createMockResponse();
          const next = jest.fn();
          await authenticateClient(req, res, next);
          return { res, next };
        };

        const refused = await runWith({ iat: cutoffSec }, [{ signed_out_all_at: cutoff }]);
        expect(refused.res.statusCode).toBe(401);
        expect(refused.res.body.body).toEqual({ code: "SESSION_ENDED" });
        expect(refused.next).not.toHaveBeenCalled();

        const allowed = await runWith({ iat: cutoffSec + 1 }, [{ signed_out_all_at: cutoff }]);
        expect(allowed.next).toHaveBeenCalled();

        const sessionToken = await runWith({ sessionId: "s-1", iat: cutoffSec - 100 }, [
          { id: "s-1", auth_method: "otp", client_id: "client-123", team_id: "org-456", stale: false },
        ]);
        expect(sessionToken.next).toHaveBeenCalled();
      });

      it("returns 403 when the company user was removed, although the login is still active", async () => {
        // Removing a company user deletes the contact row, not the login: the login stays `active` and
        // `getLoginAccessState` finds no disabled contact, so only this check can stop the request.
        const req = createMockRequest({ headers: { "x-client-token": "valid-token" } });
        const res = createMockResponse();
        const next = jest.fn();

        withLogin();
        mockedDb.query.mockResolvedValueOnce(
          createQueryResult([{ login_status: "active", is_disabled: false }])
        );
        mockedDb.query.mockResolvedValueOnce(createQueryResult([]));

        await authenticateClient(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.body).toMatchObject({ code: "ACCESS_REVOKED" });
        expect(next).not.toHaveBeenCalled();
      });
    });

    it("blocks state-changing request if origin is explicitly disallowed", async () => {
      const req = createMockRequest({
        method: "POST",
        headers: {
          origin: "https://malicious-site.com",
          "x-client-token": "valid-token",
        },
      });
      const res = createMockResponse();
      const next = jest.fn();

      await authenticateClient(req, res, next);

      expect(res.statusCode).toBe(403);
      expect(res.body.message).toContain("Request origin not allowed");
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe("requireClientPermission", () => {
    it("calls next if user has specified permission", () => {
      const req = createMockRequest() as AuthenticatedClientRequest;
      req.clientAccess = { canViewInvoices: true };
      const res = createMockResponse();
      const next = jest.fn();

      const middleware = requireClientPermission("canViewInvoices");
      middleware(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalled();
    });

    it("returns 403 if user lacks specified permission", () => {
      const req = createMockRequest() as AuthenticatedClientRequest;
      req.clientAccess = { canViewInvoices: false };
      const res = createMockResponse();
      const next = jest.fn();

      const middleware = requireClientPermission("canViewInvoices");
      middleware(req, res, next);

      expect(res.statusCode).toBe(403);
      expect(res.body.message).toContain("Insufficient permissions");
      expect(next).not.toHaveBeenCalled();
    });
  });
});
