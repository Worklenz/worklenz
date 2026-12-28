import db from "../config/db";
import { processTrialReminderStage, sendTrialEmail } from "../jobs/plan-trial-expiration-job";
import { blockReadOnlyMembers, refreshReadOnlyState, requireWritableMember } from "../middlewares/read-only-member-middleware";
import { isCustomColumnReadOnly } from "../services/custom-field-quota";
import {
  applyPlanDowngrade,
  RESTRICTED_BY_RELEASE_TAG,
  restoreOrgMembersOnUpgrade,
  selectRetainedMembers,
} from "../services/plan-downgrade-service";
import { PlanTrialService } from "../services/plan-trial-service";
import { sendEmail } from "../shared/email";
import { ORG_ENTITLEMENTS_UPDATED_EVENT } from "../shared/entitlements/entitlements-events";
import { IO } from "../shared/io";
import { checkTeamSubscriptionStatus } from "../shared/paddle-utils";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({
  query: jest.fn(),
  connect: jest.fn(),
}));

jest.mock("../shared/paddle-utils", () => ({
  checkTeamSubscriptionStatus: jest.fn(),
  getActiveTeamMemberCount: jest.fn(),
}));

jest.mock("../shared/email", () => ({
  sendEmail: jest.fn().mockResolvedValue("msg-123"),
}));

const mockDbQuery = db.query as jest.Mock;
const mockDbConnect = db.connect as jest.Mock;
const mockCheckTeamSubscriptionStatus = checkTeamSubscriptionStatus as jest.Mock;
const mockSendEmail = sendEmail as jest.Mock;

describe("Release 3 backend tasks", () => {
  const originalEnforce = process.env.LTD_DOWNGRADE_ENFORCE;
  const originalDeploymentMode = process.env.WORKLENZ_DEPLOYMENT_MODE;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
    delete process.env.LTD_DOWNGRADE_ENFORCE;
    IO.setInstance(null as any);
  });

  afterAll(() => {
    if (originalEnforce === undefined) {
      delete process.env.LTD_DOWNGRADE_ENFORCE;
    } else {
      process.env.LTD_DOWNGRADE_ENFORCE = originalEnforce;
    }
    if (originalDeploymentMode === undefined) {
      delete process.env.WORKLENZ_DEPLOYMENT_MODE;
    } else {
      process.env.WORKLENZ_DEPLOYMENT_MODE = originalDeploymentMode;
    }
    IO.setInstance(null as any);
  });

  describe("applyPlanDowngrade & restoreOrgMembersOnUpgrade", () => {
    it("preserves original grace deadline and does not restrict members while in grace period", async () => {
      const existingGrace = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
      const txClient = {
        query: jest
          .fn()
          // 1. getOrgPlanSnapshot: LTD 1 code -> seatLimit = 5
          .mockResolvedValueOnce({
            rows: [
              {
                subscription_status: "life_time_deal",
                subscription_type: "LIFE_TIME_DEAL",
                business_plan_override: false,
                team_member_limit_override: false,
                downgrade_grace_ends_at: existingGrace,
                downgrade_reason: "trial_expired",
                active_plan_trial: null,
                plan_trial_end_date: null,
                plan_name: null,
                billing_provider: null,
                quantity: null,
                redeemed_codes_count: 1,
                is_ltd: true,
              },
            ],
          })
          // 2. getOrgActiveNonGuestMembers: 6 active members (> 5 seatLimit)
          .mockResolvedValueOnce({
            rows: [
              { email: "m5@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m4@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m3@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m2@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m1@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "owner@example.com", is_owner: true, is_admin: false, is_read_only: false },
            ],
          })
          // 3. UPDATE organizations COALESCE(downgrade_grace_ends_at, ...)
          .mockResolvedValueOnce({
            rows: [{ downgrade_grace_ends_at: existingGrace }],
          }),
      } as any;

      process.env.LTD_DOWNGRADE_ENFORCE = "true";
      const result = await applyPlanDowngrade("owner-1", "ltd_redeem", txClient);

      expect(result).toEqual({
        overLimit: true,
        activeCount: 6,
        seatLimit: 5,
        graceEndsAt: existingGrace,
        restrictedCount: 0,
        membersChanged: false,
      });
      // Only 3 queries (snapshot, members, grace update) — no restriction UPDATE
      expect(txClient.query).toHaveBeenCalledTimes(3);
      expect(txClient.query.mock.calls[2][0]).toContain("COALESCE(downgrade_grace_ends_at");
    });

    it("restricts excess non-owner/non-admin members across all teams once grace expires and LTD_DOWNGRADE_ENFORCE=true", async () => {
      const expiredGrace = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const txClient = {
        query: jest
          .fn()
          .mockResolvedValueOnce({
            rows: [
              {
                subscription_status: "life_time_deal",
                subscription_type: "LIFE_TIME_DEAL",
                business_plan_override: false,
                team_member_limit_override: false,
                downgrade_grace_ends_at: expiredGrace,
                downgrade_reason: "trial_expired",
                active_plan_trial: null,
                plan_trial_end_date: null,
                plan_name: null,
                billing_provider: null,
                quantity: null,
                redeemed_codes_count: 1,
                is_ltd: true,
              },
            ],
          })
          .mockResolvedValueOnce({
            rows: [
              // Most recently added first: m6 & m5 should be restricted (7 members vs 5 seats => 2 excess)
              { email: "m6@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m5@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m4@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m3@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "m2@example.com", is_owner: false, is_admin: false, is_read_only: false },
              { email: "admin@example.com", is_owner: false, is_admin: true, is_read_only: false },
              { email: "owner@example.com", is_owner: true, is_admin: false, is_read_only: false },
            ],
          })
          .mockResolvedValueOnce({
            rows: [{ downgrade_grace_ends_at: expiredGrace }],
          })
          .mockResolvedValueOnce({ rows: [] }),
      } as any;

      process.env.LTD_DOWNGRADE_ENFORCE = "true";
      const result = await applyPlanDowngrade("owner-1", "seat_reconciliation", txClient);

      expect(result.overLimit).toBe(true);
      expect(result.restrictedCount).toBe(2);
      const restrictCall = txClient.query.mock.calls[3];
      expect(restrictCall[0]).toContain("SET is_read_only = TRUE");
      // Through the view, so pending invitees are restricted too
      expect(restrictCall[0]).toContain("LOWER(tmiv.email) = ANY($2::text[])");
      expect(restrictCall[1]).toEqual([
        "owner-1",
        ["m6@example.com", "m5@example.com"],
        RESTRICTED_BY_RELEASE_TAG,
      ]);
    });

    it.each([
      { enforced: true, expired: false, restricted: 0 },
      { enforced: false, expired: true, restricted: 0 },
      { enforced: true, expired: true, restricted: 1 },
    ])("persists owner selection (enforced=$enforced, expired=$expired)", async ({ enforced, expired, restricted }) => {
      process.env.LTD_DOWNGRADE_ENFORCE = String(enforced);
      const deadline = new Date(Date.now() + (expired ? -60000 : 60000));
      const emails = ["new", "second", "third", "fourth", "old", "owner"];
      let selection: string[] | null = null;
      const query = jest.fn(async (sql: string, values?: unknown[]) => {
        if (sql.includes("FROM organizations o")) return { rows: [{
          subscription_type: "LIFE_TIME_DEAL", redeemed_codes_count: 1, is_ltd: true,
          downgrade_grace_ends_at: deadline, downgrade_retained_emails: selection,
        }] };
        if (sql.includes("FROM team_member_info_view")) return { rows: emails.map(email => ({
          email, is_owner: email === "owner", is_admin: false,
        })) };
        if (sql.includes("SET downgrade_retained_emails =")) selection = values?.[1] as string[];
        if (sql.includes("RETURNING downgrade_grace_ends_at")) return { rows: [{ downgrade_grace_ends_at: deadline }] };
        return { rows: [] };
      });
      mockDbConnect.mockResolvedValueOnce({ query, release: jest.fn() });
      const result = await selectRetainedMembers("owner-id", ["NEW", "second", "third", "fourth"]);
      expect(selection).toEqual(["new", "second", "third", "fourth"]);
      expect(result.restrictedCount).toBe(restricted);
      const writes = query.mock.calls.filter(([sql]) => sql.includes("UPDATE team_members"));
      if (restricted === 0) expect(writes).toHaveLength(0);
      else expect(writes[0][1]).toEqual(["owner-id", ["old"], RESTRICTED_BY_RELEASE_TAG]);
    });

    it("does not start the grace clock while enforcement is off", async () => {
      const query = jest.fn(async (sql: string, _values?: unknown[]) => {
        if (sql.includes("FROM organizations o")) return { rows: [{
          subscription_type: "LIFE_TIME_DEAL", redeemed_codes_count: 1, is_ltd: true,
        }] };
        if (sql.includes("FROM team_member_info_view")) return {
          rows: Array.from({ length: 6 }, (_, i) => ({ email: `m${i}`, is_owner: false, is_admin: false })),
        };
        return { rows: [{ downgrade_grace_ends_at: null }] };
      });

      const result = await applyPlanDowngrade("owner-1", "seat_reconciliation", { query } as any);

      expect(result).toEqual(expect.objectContaining({ overLimit: true, graceEndsAt: null }));
      const update = query.mock.calls.find(([sql]) => sql.includes("RETURNING downgrade_grace_ends_at"));
      expect(update?.[1]?.[3]).toBe(false);
    });

    it("restores read-only members, clears grace columns, and emits entitlements update on upgrade", async () => {
      const emitMock = jest.fn();
      IO.setInstance({ to: jest.fn(() => ({ emit: emitMock })) } as any);

      const txClient = {
        query: jest.fn().mockResolvedValue({ rows: [] }),
        release: jest.fn(),
      };
      mockDbConnect.mockResolvedValueOnce(txClient);

      await restoreOrgMembersOnUpgrade("owner-1");

      expect(txClient.query).toHaveBeenCalledWith("BEGIN");
      expect(txClient.query.mock.calls[2][0]).toContain("SET is_read_only = FALSE");
      expect(txClient.query.mock.calls[3][0]).toContain("SET downgrade_grace_ends_at = NULL");
      expect(txClient.query).toHaveBeenCalledWith("COMMIT");
      expect(txClient.release).toHaveBeenCalled();
      expect(emitMock).toHaveBeenCalledWith(
        ORG_ENTITLEMENTS_UPDATED_EVENT,
        expect.objectContaining({ owner_id: "owner-1", reason: "plan_upgraded" })
      );
    });
  });

  describe("refreshReadOnlyState middleware", () => {
    const originalMode = process.env.WORKLENZ_DEPLOYMENT_MODE;
    beforeAll(() => { process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud"; });
    afterAll(() => { process.env.WORKLENZ_DEPLOYMENT_MODE = originalMode; });

    it("applies a restriction recorded after the session was loaded", async () => {
      (db.query as jest.Mock).mockImplementation(async (sql: string) =>
        ({ rows: sql.startsWith("SELECT is_read_only") ? [{ is_read_only: true }] : [] }));
      const req = createMockRequest({ method: "POST", path: "/tasks", user: { id: "u-1", team_id: "t-1", is_read_only: false } });
      const next = jest.fn();

      await refreshReadOnlyState(req as any, createMockResponse() as any, next);

      expect((req as any).user.is_read_only).toBe(true);
      expect(next).toHaveBeenCalled();
    });

    it("does not query for reads, owners or admins", async () => {
      (db.query as jest.Mock).mockClear();
      for (const request of [
        { method: "GET", user: { id: "u-1", team_id: "t-1" } },
        { method: "POST", user: { id: "u-1", team_id: "t-1", owner: true } },
        { method: "POST", user: { id: "u-1", team_id: "t-1", is_admin: true } },
      ]) {
        await refreshReadOnlyState(createMockRequest({ path: "/tasks", ...request }) as any, createMockResponse() as any, jest.fn());
      }
      expect(db.query).not.toHaveBeenCalled();
    });
  });

  describe("blockReadOnlyMembers middleware", () => {
    it("returns 403 MEMBER_READ_ONLY for mutating requests from read-only non-admin members", () => {
      const req = createMockRequest({
        method: "POST",
        path: "/tasks",
        user: { id: "u-1", is_read_only: true, owner: false, is_admin: false } as any,
      });
      const res = createMockResponse();
      const next = jest.fn();

      blockReadOnlyMembers(req as any, res as any, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual(
        expect.objectContaining({
          done: false,
          body: { error_code: "MEMBER_READ_ONLY" },
          message: "Your access is read-only — ask your admin.",
        })
      );
    });

    it("allows GET requests and allowlisted mutating paths", () => {
      const next = jest.fn();
      const readRes = createMockResponse();
      blockReadOnlyMembers(
        createMockRequest({
          method: "GET",
          path: "/tasks",
          user: { id: "u-1", is_read_only: true } as any,
        }) as any,
        readRes as any,
        next
      );
      expect(next).toHaveBeenCalledTimes(1);

      for (const path of [
        "/auth/logout",
        "/secure/session",
        "/admin-center/billing/request-upgrade",
        "/plan-trial/mark-end-screen-seen",
        "/notifications/read",
        "/notifications/read-all",
        "/teams/activate",
      ]) {
        const allowNext = jest.fn();
        const allowRes = createMockResponse();
        blockReadOnlyMembers(
          createMockRequest({
            method: "POST",
            path,
            user: { id: "u-1", is_read_only: true } as any,
          }) as any,
          allowRes as any,
          allowNext
        );
        expect(allowNext).toHaveBeenCalledTimes(1);
      }
    });
  });

  describe("isCustomColumnReadOnly", () => {
    it("allows editing columns 1-3 and blocks 4+ on non-Business plans", async () => {
      const client = {
        query: jest
          .fn()
          .mockResolvedValue({
            rows: [{ team_id: "team-1" }],
          }),
      } as any;

      // Setup sequential query responses for two checks
      client.query = jest
        .fn()
        // Call 1: col-2 (within top 3)
        .mockResolvedValueOnce({ rows: [{ team_id: "team-1" }] })
        .mockResolvedValueOnce({ rows: [{ id: "col-1" }, { id: "col-2" }, { id: "col-3" }] })
        // Call 2: col-4 (4th column)
        .mockResolvedValueOnce({ rows: [{ team_id: "team-1" }] })
        .mockResolvedValueOnce({ rows: [{ id: "col-1" }, { id: "col-2" }, { id: "col-3" }] });

      mockCheckTeamSubscriptionStatus.mockResolvedValue({
        subscription_type: "FREE",
        plan_name: "Free",
      });

      await expect(isCustomColumnReadOnly(client, "proj-1", "col-2")).resolves.toBe(false);
      await expect(isCustomColumnReadOnly(client, "proj-1", "col-4")).resolves.toBe(true);
    });

    it("allows editing any column on Business tier", async () => {
      const client = {
        query: jest.fn().mockResolvedValueOnce({ rows: [{ team_id: "team-1" }] }),
      } as any;

      mockCheckTeamSubscriptionStatus.mockResolvedValue({
        subscription_type: "ANNUAL_BUSINESS",
      });

      await expect(isCustomColumnReadOnly(client, "proj-1", "col-4")).resolves.toBe(false);
      expect(client.query).toHaveBeenCalledTimes(1);
    });
  });

  describe("sendTrialEmail & reminder idempotency", () => {
    it("claims earlier stages so only one reminder goes out, and links to billing", async () => {
      const previousUrl = process.env.FRONTEND_URL;
      process.env.FRONTEND_URL = "app.example.com";
      mockDbQuery.mockResolvedValueOnce({ rows: [{ id: "trial-1" }] });
      await processTrialReminderStage({
        id: "trial-1", user_id: "owner-1", email: "owner@example.com",
        trial_end_date: new Date().toISOString(), sent_reminder_stages: ["day_7"],
      }, "day_13");
      expect(mockDbQuery.mock.calls[0][1]).toEqual(["trial-1", JSON.stringify(["day_11", "day_13"]), "day_13"]);
      expect(mockSendEmail.mock.calls[0][0].html).toContain(
        "https://app.example.com/worklenz/admin-center/billing?upgrade=true"
      );
      if (previousUrl === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = previousUrl;
    });

    it("sends email via shared sendEmail", async () => {
      await sendTrialEmail({
        to: "owner@example.com",
        subject: "Trial expiring",
        template: "trial-day-reminder",
        data: {
          userName: "Alice",
          planName: "Business",
          expirationDate: "2026-12-01",
          upgradeUrl: "https://app.worklenz.com/admin-center/billing?upgrade=true",
        },
      });

      expect(mockSendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: ["owner@example.com"],
          subject: "Trial expiring",
          html: expect.stringContaining("Alice"),
        })
      );
    });

    it("records sent_reminder_stages idempotently and skips already-sent or upgraded trials", async () => {
      const trial = {
        id: "trial-1",
        user_id: "owner-1",
        email: "owner@example.com",
        user_name: "Alice",
        plan_name: "Business",
        trial_end_date: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        hours_remaining: 24,
        sent_reminder_stages: [],
      };

      // First run claims stage and sends email
      mockDbQuery.mockResolvedValueOnce({ rows: [{ id: "trial-1" }] });
      await expect(processTrialReminderStage(trial, "day_13")).resolves.toBe(true);
      expect(mockSendEmail).toHaveBeenCalledTimes(1);

      // Second run (DB returns 0 rows because stage already in sent_reminder_stages) -> does not resend
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      await expect(processTrialReminderStage(trial, "day_13")).resolves.toBe(false);
      expect(mockSendEmail).toHaveBeenCalledTimes(1);

      // Upgraded org is skipped without querying or sending
      await expect(
        processTrialReminderStage({ ...trial, is_upgraded: true }, "final_6h")
      ).resolves.toBe(false);
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
    });
    it("releases a reminder claim when the email provider rejects it", async () => {
      const trial = {
        id: "trial-1", user_id: "owner-1", email: "owner@example.com",
        trial_end_date: new Date().toISOString(), sent_reminder_stages: [],
      };
      mockDbQuery.mockResolvedValueOnce({ rows: [{ id: trial.id }] }).mockResolvedValueOnce({ rows: [] });
      mockSendEmail.mockResolvedValueOnce(null);
      await expect(processTrialReminderStage(trial, "final_6h")).rejects.toThrow("not accepted");
      // Earlier stages are released too, so one still due can go out instead
      expect(mockDbQuery).toHaveBeenLastCalledWith(
        expect.stringContaining("sent_reminder_stages, '[]'::jsonb) - $2::text[]"),
        [trial.id, ["day_7", "day_11", "day_13", "final_6h"]]
      );
    });

    it("rechecks the stage window when claiming", async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      await expect(processTrialReminderStage({
        id: "trial-1", user_id: "owner-1", email: "owner@example.com",
        trial_end_date: new Date().toISOString(),
      }, "final_6h")).resolves.toBe(false);
      expect(mockDbQuery.mock.calls[0][0]).toContain("INTERVAL '6 hours'");
      expect(mockSendEmail).not.toHaveBeenCalled();
    });

    it.each([
      { graceEndsAt: null, promised: false },
      { graceEndsAt: new Date(Date.now() + 86400000).toISOString(), promised: true },
    ])("mentions a grace period only when one is running (promised=$promised)", async ({ graceEndsAt, promised }) => {
      mockDbQuery.mockResolvedValueOnce({ rows: [{ id: "trial-1" }] });
      await processTrialReminderStage({
        id: "trial-1", user_id: "owner-1", email: "owner@example.com",
        trial_end_date: new Date().toISOString(), downgrade_grace_ends_at: graceEndsAt,
      }, "day_15_grace");
      const { html, subject } = mockSendEmail.mock.calls[0][0];
      expect(html.includes("You have until")).toBe(promised);
      expect(subject.includes("action required")).toBe(promised);
    });

    it.each([
      { method: "POST", path: "/change-password", allowed: true },
      { method: "DELETE", path: "/change-password", allowed: false },
      { method: "POST", path: "/projects", allowed: false },
    ])("read-only member $method $path allowed=$allowed", ({ method, path, allowed }) => {
      const next = jest.fn();
      blockReadOnlyMembers(
        createMockRequest({ method, path, user: { is_read_only: true } }) as any,
        createMockResponse() as any,
        next
      );
      expect(next).toHaveBeenCalledTimes(allowed ? 1 : 0);
    });

    it("rejects read-only members on routes that write through GET", () => {
      const next = jest.fn();
      const res = createMockResponse();
      requireWritableMember(createMockRequest({ method: "GET", user: { is_read_only: true } }) as any, res as any, next);
      expect(res.statusCode).toBe(403);
      expect(next).not.toHaveBeenCalled();
    });

    it.each([
      { fails: false, ending: "COMMIT" },
      { fails: true, ending: "ROLLBACK" },
    ])("re-evaluates seats in the cancel transaction ($ending)", async ({ fails, ending }) => {
      process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
      const statements: string[] = [];
      mockDbConnect.mockResolvedValueOnce({
        query: jest.fn(async (sql: string) => {
          statements.push(sql);
          if (fails && sql.includes("FROM organizations o")) throw new Error("boom");
          return { rows: sql.includes("RETURNING id") ? [{ id: "t" }] : [] };
        }),
        release: jest.fn(),
      });
      const result = await PlanTrialService.cancelPlanTrial("owner-1");
      expect(result.done).toBe(!fails);
      expect(statements.some(sql => sql.includes("FROM organizations o"))).toBe(true);
      expect(statements[statements.length - 1]).toBe(ending);
    });

    it("keeps owners already expired when a later connection fails", async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [{ user_id: "owner-a" }, { user_id: "owner-b" }] });
      mockDbConnect
        .mockResolvedValueOnce({
          query: jest.fn(async (sql: string) => ({ rows: sql.includes("RETURNING id") ? [{ id: "t" }] : [] })),
          release: jest.fn(),
        })
        .mockRejectedValueOnce(new Error("pool exhausted"));
      process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";
      await expect(PlanTrialService.expireOverdueTrialsWithOwners()).resolves.toEqual(["owner-a"]);
    });
  });
});
