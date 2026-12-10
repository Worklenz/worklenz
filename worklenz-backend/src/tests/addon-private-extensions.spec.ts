import {
  registerPrivateExtensions,
  appSumoService,
  appSumoLtdEntitlementService,
  signupEmailDomainPolicy,
} from "../shared/private-extensions";

describe("Addon private-extensions registration", () => {
  it("delegates to runtime-registered addon implementations", async () => {
    registerPrivateExtensions({
      appSumoService: {
        isAppSumoUser: () => true,
        getAppSumoPaddlePlanId: (_tier, cycle) => (cycle === "annual" ? 999 : 888),
        checkCampaignEligibility: async () => ({ eligible: true }),
        getCountdownWidget: async () => null,
        getBusinessPlanUserLimit: () => 50,
        applyAppSumoDiscount: async (_orgId, price) => ({
          discountApplied: true,
          discountAmount: price * 0.5,
          finalPrice: price * 0.5,
        }),
      },
      appSumoLtdEntitlementService: {
        getEntitlementForUser: async () => ({
          is_ltd: true,
          redeemed_codes_count: 3,
          appsumo_business_eligible: false,
        }),
        getBusinessUnlockCodeCount: () => 5,
      },
      signupEmailDomainPolicy: {
        isBlocked: async email => email.endsWith("@blocked.test"),
      },
    });

    expect(appSumoService.isAppSumoUser("LIFE_TIME_DEAL")).toBe(true);
    expect(appSumoService.getAppSumoPaddlePlanId("business", "annual")).toBe(999);
    await expect(appSumoLtdEntitlementService.getEntitlementForUser("user-1")).resolves.toEqual({
      is_ltd: true,
      redeemed_codes_count: 3,
      appsumo_business_eligible: false,
    });
    await expect(signupEmailDomainPolicy.isBlocked("a@blocked.test")).resolves.toBe(true);
  });
});
