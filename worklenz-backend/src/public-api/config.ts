import { PlanTier } from "../shared/entitlements/types";

export const PUBLIC_API_KEY_PREFIX = "wlz_pat_";
export const PUBLIC_API_KEY_DISPLAY_CHARS = 4; // e.g. wlz_pat_abcd

export type PublicApiScope = "read" | "write";

export const PUBLIC_API_SCOPES: readonly PublicApiScope[] = ["read", "write"] as const;

export const PUBLIC_API_RATE_LIMITS = {
  perKeyPerMinute: 60,
  perKeyWritesPerMinute: 20,
  perWorkspacePerDayByPlan: {
    free: 1_000,
    pro: 10_000,
    business: 50_000,
    enterprise: 200_000,
  } as Record<PlanTier, number>,
};

export const PUBLIC_API_DEFAULT_LIMIT = 25;
export const PUBLIC_API_MAX_LIMIT = 100;

export const PUBLIC_API_IDEMPOTENCY_TTL_HOURS = 24;
export const PUBLIC_API_IDEMPOTENCY_STALE_SECONDS = 120;
export const PUBLIC_API_IDEMPOTENCY_KEY_MAX_LENGTH = 255;

export const PUBLIC_API_USAGE_RETENTION_DAYS = (() => {
  const parsed = parseInt(process.env.PUBLIC_API_USAGE_RETENTION_DAYS || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 90;
})();

export const getWorkspaceDailyLimit = (tier: PlanTier | undefined): number => {
  if (!tier) return PUBLIC_API_RATE_LIMITS.perWorkspacePerDayByPlan.free;
  return PUBLIC_API_RATE_LIMITS.perWorkspacePerDayByPlan[tier]
    ?? PUBLIC_API_RATE_LIMITS.perWorkspacePerDayByPlan.free;
};
