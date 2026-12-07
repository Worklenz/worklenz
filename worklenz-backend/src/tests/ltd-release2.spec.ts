import db from "../config/db";
import AdminCenterBillingController from "../controllers/admin-center/admin-center-billing-controller";
import { NotificationsService } from "../services/notifications/notifications.service";
import {
  emitOrgEntitlementsUpdated,
  ORG_ENTITLEMENTS_UPDATED_EVENT,
} from "../shared/entitlements/entitlements-events";
import { shadowCompareBusinessAccess } from "../shared/entitlements/gates";
import { IO } from "../shared/io";
import { getOwnerIdByTeam } from "../shared/paddle-utils";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({
  query: jest.fn(),
  connect: jest.fn(),
}));

jest.mock("../shared/paddle-utils", () => ({
  checkTeamSubscriptionStatus: jest.fn(),
  getActiveTeamMemberCount: jest.fn(),
  getCurrentProjectsCount: jest.fn(),
  getFreePlanSettings: jest.fn(),
  getOwnerIdByTeam: jest.fn(),
  getTeamMemberCount: jest.fn(),
  getUsedStorage: jest.fn(),
  getCurrentSubscriptionRef: jest.fn(),
}));

jest.mock("../shared/private-extensions", () => ({
  appSumoService: {
    getCountdownWidget: jest.fn(),
  },
}));

jest.mock("../services/notifications/notifications.service", () => ({
  NotificationsService: {
    sendNotificationToUser: jest.fn().mockResolvedValue(undefined),
  },
}));

const mockQuery = db.query as jest.Mock;
const mockGetOwnerIdByTeam = getOwnerIdByTeam as jest.Mock;
const mockSendNotificationToUser = NotificationsService.sendNotificationToUser as jest.Mock;

describe("Release 2 backend tasks", () => {
  const originalShadowLog = process.env.ENTITLEMENTS_SHADOW_LOG;
  const originalDeploymentMode = process.env.WORKLENZ_DEPLOYMENT_MODE;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.ENTITLEMENTS_SHADOW_LOG;
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
    IO.setInstance(null as any);
  });

  afterAll(() => {
    if (originalShadowLog === undefined) {
      delete process.env.ENTITLEMENTS_SHADOW_LOG;
    } else {
      process.env.ENTITLEMENTS_SHADOW_LOG = originalShadowLog;
    }
    if (originalDeploymentMode === undefined) {
      delete process.env.WORKLENZ_DEPLOYMENT_MODE;
    } else {
      process.env.WORKLENZ_DEPLOYMENT_MODE = originalDeploymentMode;
    }
    IO.setInstance(null as any);
  });

  describe("shadowCompareBusinessAccess", () => {
    it("is a no-op when ENTITLEMENTS_SHADOW_LOG is not 'true'", () => {
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

      const res = shadowCompareBusinessAccess(
        { subscription_type: "FREE", owner_id: "owner-1" },
        "test-context",
        true,
      );

      expect(res).toBeNull();
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("logs structured [entitlements-shadow] mismatch when enabled and decisions differ", () => {
      process.env.ENTITLEMENTS_SHADOW_LOG = "true";
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

      const res = shadowCompareBusinessAccess(
        { subscription_type: "FREE", plan_name: "Free", owner_id: "owner-1", team_id: "team-1" },
        "unit-test",
        true,
      );

      expect(res).toEqual({ mismatch: true, legacy: true, entitlements: false });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toBe("[entitlements-shadow]");
      const payload = JSON.parse(warnSpy.mock.calls[0][1] as string);
      expect(payload).toMatchObject({
        context: "unit-test",
        legacy: true,
        entitlements: false,
        subscription_type: "FREE",
        owner_id: "owner-1",
      });

      warnSpy.mockRestore();
    });

    it("does not log when legacy and entitlements agree", () => {
      process.env.ENTITLEMENTS_SHADOW_LOG = "true";
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

      const res = shadowCompareBusinessAccess(
        { subscription_type: "ANNUAL_BUSINESS", owner_id: "owner-1" },
        "unit-test",
      );

      expect(res).toEqual({ mismatch: false, legacy: true, entitlements: true });
      expect(warnSpy).not.toHaveBeenCalled();

      warnSpy.mockRestore();
    });
  });

  describe("emitOrgEntitlementsUpdated", () => {
    it("fails gracefully when Socket.IO is not initialized", async () => {
      await expect(emitOrgEntitlementsUpdated("owner-1", "appsumo_redeem")).resolves.toBeUndefined();
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it("emits org:entitlements_updated to owner and active team member rooms", async () => {
      const mockEmit = jest.fn();
      const mockTo = jest.fn().mockReturnValue({ emit: mockEmit });
      IO.setInstance({ to: mockTo } as any);

      mockQuery.mockResolvedValueOnce({
        rows: [{ user_id: "owner-1" }, { user_id: "member-1" }, { user_id: "member-2" }],
      });

      await emitOrgEntitlementsUpdated("owner-1", "appsumo_redeem");

      expect(mockTo).toHaveBeenCalledWith("user:owner-1");
      expect(mockTo).toHaveBeenCalledWith("user:member-1");
      expect(mockTo).toHaveBeenCalledWith("user:member-2");
      expect(mockEmit).toHaveBeenCalledTimes(3);
      expect(mockEmit).toHaveBeenCalledWith(
        ORG_ENTITLEMENTS_UPDATED_EVENT,
        expect.objectContaining({
          owner_id: "owner-1",
          reason: "appsumo_redeem",
          timestamp: expect.any(String),
        }),
      );
    });

    it("falls back to owner room if DB query fails", async () => {
      const mockEmit = jest.fn();
      const mockTo = jest.fn().mockReturnValue({ emit: mockEmit });
      IO.setInstance({ to: mockTo } as any);

      mockQuery.mockRejectedValueOnce(new Error("DB offline"));

      await expect(emitOrgEntitlementsUpdated("owner-1", "trial_expired")).resolves.toBeUndefined();

      expect(mockTo).toHaveBeenCalledWith("user:owner-1");
      expect(mockEmit).toHaveBeenCalledWith(
        ORG_ENTITLEMENTS_UPDATED_EVENT,
        expect.objectContaining({ owner_id: "owner-1", reason: "trial_expired" }),
      );
    });
  });

  describe("AdminCenterBillingController.requestUpgrade", () => {
    it("returns 401 when user is not authenticated", async () => {
      const req = createMockRequest({ user: undefined });
      const res = createMockResponse();

      await AdminCenterBillingController.requestUpgrade(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({ done: false, message: "Unauthorized" }),
      );
    });

    it("notifies the organization owner and returns 200 { sent: true }", async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });
      mockQuery.mockResolvedValueOnce({ rows: [{ res: true }] });
      const req = createMockRequest({
        user: {
          id: "member-1",
          owner_id: "owner-1",
          team_id: "team-1",
          team_name: "Acme",
          name: "Alice",
        } as any,
        body: { feature: "Finance" },
      });
      const res = createMockResponse();

      await AdminCenterBillingController.requestUpgrade(req, res);

      expect(mockQuery).toHaveBeenCalledWith(
        "SELECT create_notification($1, $2, $3, $4, $5) AS res;",
        ["owner-1", "team-1", null, null, expect.stringContaining("Alice")],
      );
      expect(mockSendNotificationToUser).toHaveBeenCalledWith(
        "owner-1",
        "member-1",
        "Acme",
        "team-1",
        expect.stringContaining("Finance"),
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          done: true,
          body: { sent: true },
        }),
      );
    });

    it("does not notify the owner again for the same request within a day", async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] });
      mockSendNotificationToUser.mockClear();
      mockQuery.mockClear();
      const req = createMockRequest({
        user: { id: "member-1", owner_id: "owner-1", team_id: "team-1", name: "Alice" } as any,
        body: { feature: "Finance" },
      });
      const res = createMockResponse();

      await AdminCenterBillingController.requestUpgrade(req, res);

      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(mockSendNotificationToUser).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({ done: true, body: { sent: true, already_requested: true } }),
      );
    });

    it("still notifies the owner when the duplicate check fails", async () => {
      mockQuery.mockRejectedValueOnce(new Error("DB offline"));
      mockQuery.mockResolvedValueOnce({ rows: [{ res: true }] });
      mockSendNotificationToUser.mockClear();
      const req = createMockRequest({
        user: { id: "member-1", owner_id: "owner-1", team_id: "team-1", name: "Alice" } as any,
        body: {},
      });
      const res = createMockResponse();

      await AdminCenterBillingController.requestUpgrade(req, res);

      expect(mockSendNotificationToUser).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it("resolves owner via getOwnerIdByTeam and succeeds even if create_notification fails", async () => {
      mockGetOwnerIdByTeam.mockResolvedValueOnce("owner-2");
      mockQuery.mockResolvedValueOnce({ rows: [] });
      mockQuery.mockRejectedValueOnce(new Error("notification fn unavailable"));

      const req = createMockRequest({
        user: {
          id: "member-2",
          team_id: "team-2",
          name: "Bob",
        } as any,
        body: {},
      });
      const res = createMockResponse();

      await AdminCenterBillingController.requestUpgrade(req, res);

      expect(mockGetOwnerIdByTeam).toHaveBeenCalledWith("team-2");
      expect(mockSendNotificationToUser).toHaveBeenCalledWith(
        "owner-2",
        "member-2",
        "",
        "team-2",
        expect.stringContaining("Bob"),
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          done: true,
          body: { sent: true },
        }),
      );
    });
  });
});
