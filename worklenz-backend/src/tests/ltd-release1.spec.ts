import { isAppSumoBusiness } from "../middlewares/subscription-middleware";
import { classifyCandidate } from "../../scripts/backfill-ltd-overrides-and-free";

describe("Release 1 — LTD entitlement & backfill guards", () => {
  describe("isAppSumoBusiness (B4)", () => {
    it("does not grant Business from plan_name alone when valid codes < 5", () => {
      expect(
        isAppSumoBusiness({
          subscription_type: "LIFE_TIME_DEAL",
          plan_name: "Business Plan",
          redeemed_codes_count: 2,
          business_plan_override: false,
        })
      ).toBe(false);
    });

    it("grants Business when redeemed_codes_count >= 5 or override is true", () => {
      expect(
        isAppSumoBusiness({
          subscription_type: "LIFE_TIME_DEAL",
          redeemed_codes_count: 5,
        })
      ).toBe(true);

      expect(
        isAppSumoBusiness({
          subscription_type: "LIFE_TIME_DEAL",
          redeemed_codes_count: 1,
          business_plan_override: true,
        })
      ).toBe(true);
    });
  });

  describe("classifyCandidate (backfill & idempotency)", () => {
    const ltdTypeId = 4;

    it("auto-repairs an LTD org marked Free and is idempotent on re-run", () => {
      const row = {
        user_id: "org-1",
        license_type_id: 1,
        license_key: "FREE",
        subscription_status: "free",
        trial_in_progress: true,
        storage: 100,
        business_plan_override: false,
        team_member_limit_override: false,
        override_origin: null,
        valid_codes: 2,
        total_codes: 2,
        valid_storage_sum: 20480,
      };

      const item = classifyCandidate(row, ltdTypeId);
      expect(item?.category).toBe("ltd_marked_free");
      expect(item?.action).toBe("auto_repair");
      expect(item?.after).toEqual({
        license_type_id: ltdTypeId,
        subscription_status: "life_time_deal",
        trial_in_progress: false,
        storage: 20480,
        business_plan_override: false,
        team_member_limit_override: false,
        override_origin: null,
      });

      const secondRun = classifyCandidate(
        {
          ...row,
          license_type_id: ltdTypeId,
          license_key: "LIFE_TIME_DEAL",
          subscription_status: "life_time_deal",
          trial_in_progress: false,
          storage: 20480,
        },
        ltdTypeId
      );
      expect(secondRun).toBeNull();
    });

    it("auto-repairs a code-granted override whose refunds reduced valid codes below 5", () => {
      const row = {
        user_id: "org-2",
        license_type_id: 4,
        license_key: "LIFE_TIME_DEAL",
        subscription_status: "life_time_deal",
        trial_in_progress: false,
        storage: 10240,
        business_plan_override: true,
        team_member_limit_override: true,
        override_origin: "appsumo_codes",
        valid_codes: 1,
        total_codes: 5,
        valid_storage_sum: 10240,
      };

      const item = classifyCandidate(row, ltdTypeId);
      expect(item?.category).toBe("refunded_override");
      expect(item?.action).toBe("auto_repair");
      expect(item?.after).toEqual({
        business_plan_override: false,
        team_member_limit_override: false,
        override_origin: null,
      });

      const secondRun = classifyCandidate(
        { ...row, business_plan_override: false, team_member_limit_override: false },
        ltdTypeId
      );
      expect(secondRun).toBeNull();
    });

    it("quarantines ambiguous overrides (< 5 total codes, no origin) and skips manual grants", () => {
      const ambiguous = classifyCandidate(
        {
          user_id: "org-3",
          license_type_id: 4,
          license_key: "LIFE_TIME_DEAL",
          subscription_status: "life_time_deal",
          trial_in_progress: false,
          storage: 10240,
          business_plan_override: true,
          team_member_limit_override: true,
          override_origin: null,
          valid_codes: 1,
          total_codes: 1,
          valid_storage_sum: 10240,
        },
        ltdTypeId
      );
      expect(ambiguous?.category).toBe("ambiguous_override");
      expect(ambiguous?.action).toBe("manual_review");
      expect(ambiguous?.after).toBeNull();

      const manual = classifyCandidate(
        {
          user_id: "org-4",
          license_type_id: 4,
          license_key: "LIFE_TIME_DEAL",
          subscription_status: "life_time_deal",
          trial_in_progress: false,
          storage: 10240,
          business_plan_override: true,
          team_member_limit_override: true,
          override_origin: "manual_grant",
          valid_codes: 1,
          total_codes: 1,
          valid_storage_sum: 10240,
        },
        ltdTypeId
      );
      expect(manual).toBeNull();
    });

    it("never auto-clears an untagged override, even after 5+ codes were redeemed and refunded", () => {
      const item = classifyCandidate(
        {
          user_id: "org-5",
          license_type_id: 4,
          license_key: "LIFE_TIME_DEAL",
          subscription_status: "life_time_deal",
          trial_in_progress: false,
          storage: 10240,
          business_plan_override: true,
          team_member_limit_override: true,
          override_origin: null,
          valid_codes: 1,
          total_codes: 5,
          valid_storage_sum: 10240,
        },
        ltdTypeId
      );
      expect(item?.category).toBe("ambiguous_override");
      expect(item?.action).toBe("manual_review");
      expect(item?.after).toBeNull();
    });

    it("keeps a manual grant even after 5+ codes were redeemed and refunded", () => {
      const item = classifyCandidate(
        {
          user_id: "org-6",
          license_type_id: 4,
          license_key: "LIFE_TIME_DEAL",
          subscription_status: "life_time_deal",
          trial_in_progress: false,
          storage: 10240,
          business_plan_override: true,
          team_member_limit_override: true,
          override_origin: "manual_grant",
          valid_codes: 1,
          total_codes: 5,
          valid_storage_sum: 10240,
        },
        ltdTypeId
      );
      expect(item).toBeNull();
    });
  });
});
