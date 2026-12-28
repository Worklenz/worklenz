// Legacy plan checks only apply to cloud deployments; self-hosted grants Business to everyone.
process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

import {
  FEATURE_KEYS,
  FEATURE_REGISTRY,
  PLAN_TIER_RANK,
  compareWithLegacy,
  hasFeature,
  legacySnapshotToPlanSources,
  resetShadowState,
  resolveEntitlements,
  resolveEntitlementsFromSources,
  runShadowComparison,
  shadowStats,
  tierFromPlanName,
} from "../shared/entitlements";

jest.mock("../shared/paddle-utils");
jest.mock("../shared/utils", () => ({
  log_error: jest.fn(),
}));

const NOW = new Date("2026-10-15T00:00:00Z");
const FUTURE = "2026-10-29T00:00:00Z";
const PAST = "2026-10-01T00:00:00Z";

const paddle = (plan_name: string, extra: Record<string, unknown> = {}) => ({
  subscription_type: "PADDLE",
  plan_name,
  ...extra,
});

describe("feature registry", () => {
  it("gates the client portal at pro, always enforced, with branding left at business", () => {
    for (const key of [
      "client_portal", "client_portal_requests", "client_portal_chats", "client_portal_services", "client_portal_invoices",
    ] as const) {
      expect(FEATURE_REGISTRY[key].minTier).toBe("pro");
      expect((FEATURE_REGISTRY[key] as { alwaysEnforce?: boolean }).alwaysEnforce).toBe(true);
    }
    expect(FEATURE_REGISTRY.client_portal_branding.minTier).toBe("business");
  });

  it("has a valid minimum tier for every feature", () => {
    for (const key of FEATURE_KEYS) {
      expect(PLAN_TIER_RANK[FEATURE_REGISTRY[key].minTier as keyof typeof PLAN_TIER_RANK]).toBeDefined();
    }
  });

  it("gates the Business-only matrix rows at business", () => {
    for (const key of [
      "finance_module", "billable_reporting", "client_portal_branding", "slack_integration",
      "advanced_reporting", "priority_support", "gantt_edit", "planner_schedule_edit", "planner_timeline", "planner_workload",
    ] as const) {
      expect(FEATURE_REGISTRY[key].minTier).toBe("business");
    }
  });
});

describe("resolveEntitlements", () => {
  it("free: matrix free features, no guests, 5 seats", () => {
    const e = resolveEntitlements({ subscription_type: "FREE" }, NOW);
    expect(e.tier).toBe("free");
    expect(hasFeature(e, "kanban_board")).toBe(true);
    expect(hasFeature(e, "project_phases")).toBe(false);
    expect(hasFeature(e, "client_portal")).toBe(false);
    expect(e.guestLimit).toBe(0);
    expect(e.seatLimit).toBe(5);
  });

  it("treats a missing session as free", () => {
    expect(resolveEntitlements(null, NOW).tier).toBe("free");
  });

  it("classic Pro: read-only Schedule and other Pro features", () => {
    const e = resolveEntitlements(paddle("Pro", { quantity: 8 }), NOW);
    expect(e.tier).toBe("pro");
    expect(e.primarySource).toBe("paddle_classic");
    expect(hasFeature(e, "project_health")).toBe(true);
    expect(hasFeature(e, "reports_export")).toBe(true);
    expect(hasFeature(e, "planner_schedule")).toBe(true);
    expect(hasFeature(e, "planner_schedule_edit")).toBe(false);
    expect(hasFeature(e, "finance_module")).toBe(false);
    expect(hasFeature(e, "client_portal")).toBe(true);
    expect(hasFeature(e, "client_portal_invoices")).toBe(true);
    expect(hasFeature(e, "client_portal_branding")).toBe(false);
    expect(e.guestLimit).toBe(-1);
    expect(e.seatLimit).toBe(-1);
  });

  it("classic: the subscription quantity is not a seat cap", () => {
    const flat = paddle("Business (Annual)", { billing_provider: "paddle_classic", quantity: 1 });
    expect(resolveEntitlements(flat, NOW).seatLimit).toBe(-1);
    // Still uncapped when the organization also holds lifetime codes.
    expect(resolveEntitlements({ ...flat, is_ltd: true, redeemed_codes_count: 1, ltd_users: 50 }, NOW).seatLimit).toBe(-1);
  });

  it("Paddle Billing: the purchased quantity is the seat cap", () => {
    const e = resolveEntitlements(paddle("Pro", { billing_provider: "paddle_billing", quantity: 8 }), NOW);
    expect(e.seatLimit).toBe(8);
  });

  it("lifetime codes grant the seats recorded on them, never fewer than 5 per code", () => {
    const ltd = { subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 1 };
    expect(resolveEntitlements({ ...ltd, ltd_users: 50 }, NOW).seatLimit).toBe(50);
    expect(resolveEntitlements({ ...ltd, ltd_users: "100" }, NOW).seatLimit).toBe(100);
    expect(resolveEntitlements({ ...ltd, ltd_users: 2 }, NOW).seatLimit).toBe(5);
  });

  it("team member limit override lifts the seat cap", () => {
    for (const subscription_type of ["FREE", "LIFE_TIME_DEAL"]) {
      const e = resolveEntitlements(
        { subscription_type, is_ltd: true, redeemed_codes_count: 1, team_member_limit_override: true },
        NOW,
      );
      expect(e.seatLimit).toBe(-1);
    }
  });

  it("new Paddle Billing Pro: read-only Schedule", () => {
    const e = resolveEntitlements(paddle("Pro", { billing_provider: "paddle_billing" }), NOW);
    expect(e.primarySource).toBe("paddle_billing");
    expect(hasFeature(e, "project_health")).toBe(true);
    expect(hasFeature(e, "planner_schedule")).toBe(true);
    expect(hasFeature(e, "planner_schedule_edit")).toBe(false);
    expect(hasFeature(e, "planner_workload")).toBe(false);
    expect(e.seatLimit).toBe(-1);
  });

  it("business: everything Business, unlimited guests", () => {
    const e = resolveEntitlements(paddle("Business Plan"), NOW);
    expect(e.tier).toBe("business");
    for (const key of ["finance_module", "client_portal", "client_portal_branding", "planner_schedule", "slack_integration", "advanced_reporting"] as const) {
      expect(hasFeature(e, key)).toBe(true);
    }
    expect(e.guestLimit).toBe(-1);
  });

  it("business trial grants Business until it expires", () => {
    const active = resolveEntitlements(
      { subscription_type: "BUSINESS_TRIAL", active_plan_trial: "BUSINESS_LARGE", plan_trial_end_date: FUTURE },
      NOW,
    );
    expect(active.tier).toBe("business");
    expect(active.primarySource).toBe("trial");

    const expired = resolveEntitlements(
      { subscription_type: "FREE", active_plan_trial: "BUSINESS_LARGE", plan_trial_end_date: PAST },
      NOW,
    );
    expect(expired.tier).toBe("free");
  });

  it("AppSumo LTD (1 code): Pro features, 5 seats, unlimited guests, client portal, Timeline and Workload only, no Business features", () => {
    const e = resolveEntitlements({ subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 1 }, NOW);
    expect(e.tier).toBe("pro");
    expect(e.primarySource).toBe("appsumo_ltd");
    expect(hasFeature(e, "planner_workload")).toBe(true);
    expect(hasFeature(e, "planner_timeline")).toBe(true);
    expect(hasFeature(e, "planner_schedule")).toBe(false); // matrix: AppSumo No
    expect(hasFeature(e, "finance_module")).toBe(false);
    expect(hasFeature(e, "members_progress")).toBe(false); // matrix: AppSumo No
    expect(e.seatLimit).toBe(5);
    expect(e.guestLimit).toBe(-1);
    expect(hasFeature(e, "client_portal")).toBe(true);
    expect(hasFeature(e, "client_portal_branding")).toBe(false);
  });

  it("AppSumo Business (5+ codes): Business features including advanced reporting; seats still scale by code", () => {
    const five = resolveEntitlements({ subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 5 }, NOW);
    expect(five.tier).toBe("business");
    expect(five.seatLimit).toBe(25);
    expect(five.guestLimit).toBe(-1);
    expect(hasFeature(five, "advanced_reporting")).toBe(true);
    expect(hasFeature(five, "finance_module")).toBe(true);
    expect(hasFeature(five, "client_portal_branding")).toBe(true);

    const many = resolveEntitlements({ subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 14 }, NOW);
    expect(many.tier).toBe("business");
    expect(many.seatLimit).toBe(50);
  });

  it("LTD holder on a Business trial gets Business now, LTD seats and guests combine", () => {
    const e = resolveEntitlements(
      {
        subscription_type: "BUSINESS_TRIAL", active_plan_trial: "BUSINESS_LARGE", plan_trial_end_date: FUTURE,
        is_ltd: true, redeemed_codes_count: 2,
      },
      NOW,
    );
    expect(e.tier).toBe("business");
    expect(hasFeature(e, "finance_module")).toBe(true);
    expect(e.sources.map((s) => s.kind).sort()).toEqual(["appsumo_ltd", "trial"]);
  });

  it("AppSumo Expansion: LTD seats plus paid seats, Business features", () => {
    const e = resolveEntitlementsFromSources([
      { kind: "appsumo_ltd", tier: "pro", seats: 10, guests: -1, redeemedCodes: 2 },
      { kind: "appsumo_expansion", tier: "business", seats: 7 },
    ]);
    expect(e.tier).toBe("business");
    expect(e.seatLimit).toBe(17);
    expect(e.guestLimit).toBe(-1);
    expect(hasFeature(e, "client_portal")).toBe(true);
  });

  it("AppSumo Expansion subscriber with LTD codes: Business features, LTD seats plus paid seats", () => {
    const e = resolveEntitlements(
      {
        subscription_type: "PADDLE",
        plan_name: "Business AppSumo Expansion (per seat, monthly)",
        billing_provider: "paddle_billing",
        quantity: 3,
        is_ltd: true,
        redeemed_codes_count: 2,
      },
      NOW,
    );
    expect(e.tier).toBe("business");
    expect(e.sources.map((s) => s.kind).sort()).toEqual(["appsumo_ltd", "paddle_billing"]);
    expect(e.seatLimit).toBe(13); // 2 codes x 5 seats + 3 paid seats
    expect(e.guestLimit).toBe(-1);
    expect(hasFeature(e, "client_portal")).toBe(true);
  });

  describe("hosted MCP and Business-data API (PRD plan access table)", () => {
    const expectAccess = (
      snapshot: Parameters<typeof resolveEntitlements>[0],
      expected: { mcp: boolean; businessData: boolean },
    ) => {
      const e = resolveEntitlements(snapshot, NOW);
      expect(hasFeature(e, "mcp_hosted")).toBe(expected.mcp);
      expect(hasFeature(e, "api_business_data")).toBe(expected.businessData);
    };

    it("registers mcp_hosted at Free (cloud only) and api_business_data at Business, both always enforced", () => {
      expect(FEATURE_REGISTRY.mcp_hosted.minTier).toBe("free");
      expect(FEATURE_REGISTRY.mcp_hosted.alwaysEnforce).toBe(true);
      expect(FEATURE_REGISTRY.mcp_hosted.denySources).toContain("self_hosted");
      expect(FEATURE_REGISTRY.api_business_data.minTier).toBe("business");
      expect(FEATURE_REGISTRY.api_business_data.alwaysEnforce).toBe(true);
    });

    it("LTD on Pro (1-4 codes): core MCP on, Business-data API off until they upgrade", () => {
      for (const codes of [1, 2, 4]) {
        expectAccess(
          { subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: codes },
          { mcp: true, businessData: false },
        );
      }
    });

    it("LTD mapped to Business (5+ codes): both included at no extra cost", () => {
      expectAccess(
        { subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 5 },
        { mcp: true, businessData: true },
      );
      expectAccess(
        { subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 15 },
        { mcp: true, businessData: true },
      );
    });

    it("LTD on discounted Business (AppSumo Expansion plan): both on", () => {
      expectAccess(
        {
          subscription_type: "PADDLE",
          plan_name: "Business AppSumo Expansion (per seat, monthly)",
          billing_provider: "paddle_billing",
          quantity: 3,
          is_ltd: true,
          redeemed_codes_count: 2,
        },
        { mcp: true, businessData: true },
      );
    });

    it("monthly Pro and classic Pro: core MCP on, Business-data API off", () => {
      expectAccess(paddle("Pro", { quantity: 8 }), { mcp: true, businessData: false });
      expectAccess(paddle("Pro", { billing_provider: "paddle_billing" }), { mcp: true, businessData: false });
    });

    it("Business subscriber, Business trial and manual override: both on", () => {
      expectAccess(paddle("Business Plan"), { mcp: true, businessData: true });
      expectAccess(
        { subscription_type: "BUSINESS_TRIAL", active_plan_trial: "BUSINESS_LARGE", plan_trial_end_date: FUTURE },
        { mcp: true, businessData: true },
      );
      expectAccess({ subscription_type: "FREE", business_plan_override: true }, { mcp: true, businessData: true });
    });

    it("free accounts: core MCP on, Business-data API off", () => {
      expectAccess({ subscription_type: "FREE" }, { mcp: true, businessData: false });
      expectAccess(null, { mcp: true, businessData: false });
    });

    it("returns to the lifetime deal once the Business source is gone, losing Business-data API while keeping core MCP", () => {
      const onBusiness = {
        subscription_type: "PADDLE",
        plan_name: "Business AppSumo Expansion (per seat, monthly)",
        billing_provider: "paddle_billing",
        quantity: 3,
        is_ltd: true,
        redeemed_codes_count: 2,
      };
      expect(hasFeature(resolveEntitlements(onBusiness, NOW), "mcp_hosted")).toBe(true);
      expect(hasFeature(resolveEntitlements(onBusiness, NOW), "api_business_data")).toBe(true);

      // Same workspace after the paid period ends: the subscription row no longer counts, but the
      // redeemed codes still do, so the lifetime plan is what remains.
      const afterReturn = { ...onBusiness, subscription_type: "FREE", plan_name: null, quantity: null };
      const e = resolveEntitlements(afterReturn, NOW);
      expect(e.tier).toBe("pro");
      expect(e.primarySource).toBe("appsumo_ltd");
      expect(e.seatLimit).toBe(10); // 2 codes x 5 seats: the lifetime allowance, nobody is removed here
      expect(hasFeature(e, "mcp_hosted")).toBe(true);
      expect(hasFeature(e, "api_business_data")).toBe(false);
      expect(hasFeature(e, "finance_module")).toBe(false); // Business data is gated, not deleted
    });

    it("a cancelled subscription (row keeps its plan name) returns an LTD holder to the lifetime plan", () => {
      const cancelled = {
        subscription_type: "PADDLE",
        subscription_status: "deleted",
        plan_name: "Business AppSumo Expansion (per seat, monthly)",
        quantity: 3,
        is_ltd: true,
        redeemed_codes_count: 2,
      };
      const e = resolveEntitlements(cancelled, NOW);
      expect(e.sources.map((s) => s.kind)).toEqual(["appsumo_ltd"]);
      expect(e.seatLimit).toBe(10);
      expect(hasFeature(e, "mcp_hosted")).toBe(true);
      expect(hasFeature(e, "api_business_data")).toBe(false);

      const stillPaying = resolveEntitlements({ ...cancelled, subscription_status: "past_due" }, NOW);
      expect(hasFeature(stillPaying, "mcp_hosted")).toBe(true);
      expect(hasFeature(stillPaying, "api_business_data")).toBe(true);
    });

    it("a cancelled subscription without a lifetime deal is unchanged", () => {
      const e = resolveEntitlements(paddle("Pro", { subscription_status: "deleted" }), NOW);
      expect(e.primarySource).toBe("paddle_classic");
    });

    it("self-hosted installs do not get hosted MCP, but keep Business-data API access", () => {
      const e = resolveEntitlements({ subscription_type: "SELF_HOSTED" }, NOW);
      expect(hasFeature(e, "mcp_hosted")).toBe(false);
      expect(hasFeature(e, "api_business_data")).toBe(true);
    });
  });

  it("self hosted and manual override are Business with unlimited seats and guests", () => {
    for (const snapshot of [{ subscription_type: "SELF_HOSTED" }, { subscription_type: "FREE", business_plan_override: true }]) {
      const e = resolveEntitlements(snapshot, NOW);
      expect(e.tier).toBe("business");
      expect(e.seatLimit).toBe(-1);
      expect(e.guestLimit).toBe(-1);
    }
  });

  it("custom (DirectPay) plans resolve by plan name, unknown names count as Pro", () => {
    expect(resolveEntitlements({ subscription_type: "CUSTOM", plan_name: "Business Plan" }, NOW).tier).toBe("business");
    expect(resolveEntitlements({ subscription_type: "CUSTOM", plan_name: "Pro Plan" }, NOW).tier).toBe("pro");
    expect(resolveEntitlements({ subscription_type: "CUSTOM", plan_name: "Something" }, NOW).tier).toBe("pro");
  });

  it("enterprise trial resolves to enterprise", () => {
    const e = resolveEntitlements(
      { subscription_type: "ENTERPRISE_TRIAL", active_plan_trial: "ENTERPRISE", plan_trial_end_date: FUTURE },
      NOW,
    );
    expect(e.tier).toBe("enterprise");
    expect(hasFeature(e, "finance_module")).toBe(true);
  });
});

describe("plan name mapping", () => {
  it.each([
    ["Business Plan", "business"],
    ["Enterprise", "enterprise"],
    ["Professional", "pro"],
    ["Pro", "pro"],
    ["", null],
    [undefined, null],
  ])("%p -> %p", (name, tier) => {
    expect(tierFromPlanName(name as string | undefined)).toBe(tier);
  });
});

describe("legacySnapshotToPlanSources", () => {
  it("returns a free source when nothing applies", () => {
    expect(legacySnapshotToPlanSources({}, NOW)).toEqual([{ kind: "free", tier: "free" }]);
  });
});

describe("self-hosted deployment", () => {
  afterEach(() => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
  });

  it("grants every Business feature regardless of the subscription data", () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";
    const e = resolveEntitlements({ subscription_type: "FREE" }, NOW);
    expect(e.tier).toBe("business");
    expect(e.primarySource).toBe("self_hosted");
    expect(hasFeature(e, "finance_module")).toBe(true);
    expect(hasFeature(e, "client_portal")).toBe(true);
    expect(resolveEntitlements(null, NOW).primarySource).toBe("self_hosted");
  });
});

describe("shadow comparison", () => {
  beforeEach(() => {
    resetShadowState();
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.ENTITLEMENTS_SHADOW_MODE;
  });

  const compare = (user: any) => compareWithLegacy(user, resolveEntitlements(user, NOW));

  it("agrees with the legacy checks for the mainstream plans", () => {
    const agreeing = [
      { subscription_type: "FREE" },
      paddle("Business Plan"),
      paddle("Professional"),
      { subscription_type: "SELF_HOSTED" },
      { subscription_type: "ANNUAL_BUSINESS" },
      { subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 1 },
      { subscription_type: "FREE", business_plan_override: true },
      { subscription_type: "BUSINESS_TRIAL", active_plan_trial: "BUSINESS_LARGE", plan_trial_end_date: FUTURE, plan_name: "business" },
    ];
    for (const user of agreeing) expect(compare(user)).toEqual([]);
  });

  it("flags known legacy inconsistencies", () => {
    // A plan named "Pro" gets unlimited guests from the legacy check too, so it agrees with the matrix.
    expect(compare(paddle("Pro"))).toEqual([]);
    // Custom/DirectPay Business never passes the legacy business check.
    expect(compare({ subscription_type: "CUSTOM", plan_name: "Business Plan" })).toEqual([
      { check: "business_features", legacy: false, entitlements: true },
    ]);
  });

  it("logs a mismatch once per user/check, and counts compared sessions", () => {
    // Custom/DirectPay Business never passes the legacy business check, so it always mismatches.
    const user = { id: "u1", team_id: "t1", subscription_type: "CUSTOM", plan_name: "Business Plan" };
    const e = resolveEntitlements(user, NOW);
    runShadowComparison(user, e, 1000);
    runShadowComparison(user, e, 2000);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(shadowStats).toEqual({ compared: 2, mismatched: 2, logged: 1 });

    // Logs again after the dedupe window.
    runShadowComparison(user, e, 1000 + 7 * 60 * 60 * 1000);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it("does nothing when disabled", () => {
    process.env.ENTITLEMENTS_SHADOW_MODE = "off";
    const user = { id: "u1", ...paddle("Pro") };
    runShadowComparison(user, resolveEntitlements(user, NOW));
    expect(console.warn).not.toHaveBeenCalled();
    expect(shadowStats.compared).toBe(0);
  });
});
