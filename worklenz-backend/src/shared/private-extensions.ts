import { log_error } from "./utils";
import {
  AppSumoStatus,
} from "../interfaces/plan-recommendation";

/**
 * Extension point for functionality that must never ship in the published (public) tree —
 * currently the AppSumo lifetime-deal campaign and (separately) DirectPay. The real
 * implementations live in src/private/, which is excluded when the public tree is built.
 * Everything here degrades to a safe no-op when src/private/ isn't present, so ee/ and core
 * code can depend on these interfaces unconditionally.
 */

export interface IAppSumoService {
  isAppSumoUser(subscriptionType?: string, planName?: string): boolean;
  getAppSumoPaddlePlanId(planTier: string, billingCycle: "monthly" | "annual"): number | null;
  checkCampaignEligibility(organizationId: string): Promise<{
    eligible: boolean;
    campaignId?: string;
    discountAmount?: number;
    finalPrice?: number;
    expiresAt?: Date;
    message?: string;
    remainingDays?: number;
    remainingHours?: number;
    remainingMinutes?: number;
  }>;
  getCountdownWidget(organizationId: string): Promise<{
    isVisible: boolean;
    remainingDays: number;
    remainingHours: number;
    remainingMinutes: number;
    urgencyLevel: string;
    message: string;
    ctaText: string;
    ctaUrl: string;
  } | null>;
  getBusinessPlanUserLimit(subscriptionType?: string, planName?: string, defaultLimit?: number): number;
  applyAppSumoDiscount(organizationId: string, originalPrice: number, planTier: string): Promise<{
    discountApplied: boolean;
    discountAmount: number;
    finalPrice: number;
    paddlePlanId?: number;
    specialUserLimit?: number;
  }>;
}

export interface IAppSumoLtdEntitlement {
  is_ltd: boolean;
  redeemed_codes_count: number;
  appsumo_business_eligible: boolean;
}

export interface IAppSumoLtdEntitlementService {
  getEntitlementForUser(userId: string): Promise<IAppSumoLtdEntitlement>;
  getBusinessUnlockCodeCount(): number;
}

export interface IAppSumoMigrationService {
  checkAppSumoEligibility(organizationId: string): Promise<AppSumoStatus | null>;
  getAppSumoRecommendations(organizationId: string): Promise<any>;
  getCountdownWidget(organizationId: string): Promise<any>;
  processAppSumoMigration(organizationId: string, targetPlanTier: string, billingCycle: "monthly" | "annual"): Promise<any>;
  sendMigrationNotifications(): Promise<any>;
  getAppSumoAnalytics(): Promise<any>;
}

const noopAppSumoService: IAppSumoService = {
  isAppSumoUser: () => false,
  getAppSumoPaddlePlanId: () => null,
  checkCampaignEligibility: async () => ({ eligible: false, message: "Not available" }),
  getCountdownWidget: async () => null,
  getBusinessPlanUserLimit: (_subscriptionType, _planName, defaultLimit = 25) => defaultLimit,
  applyAppSumoDiscount: async (_organizationId, originalPrice) => ({
    discountApplied: false,
    discountAmount: 0,
    finalPrice: originalPrice,
  }),
};

const noopAppSumoLtdEntitlementService: IAppSumoLtdEntitlementService = {
  getEntitlementForUser: async () => ({
    is_ltd: false,
    redeemed_codes_count: 0,
    appsumo_business_eligible: false,
  }),
  getBusinessUnlockCodeCount: () => 5,
};

const noopAppSumoMigrationService: IAppSumoMigrationService = {
  checkAppSumoEligibility: async () => null,
  getAppSumoRecommendations: async () => null,
  getCountdownWidget: async () => null,
  processAppSumoMigration: async () => ({ success: false, error: "Not available" }),
  sendMigrationNotifications: async () => ({
    success: true,
    notificationsSent: 0,
    notifications: [],
    errors: [],
  }),
  getAppSumoAnalytics: async () => ({
    totalAppSumoUsers: 0,
    migratedUsers: 0,
    pendingMigrations: 0,
    averageDiscountApplied: 0,
    annualPlanMigrations: 0,
    monthlyPlanMigrations: 0,
    migrationRate: 0,
    eligibleForMigration: 0,
    urgentUsers: 0,
    revenueImpact: { potentialRevenue: 0, actualRevenue: 0, lostRevenue: 0 },
    conversionRate: 0,
  }),
};

export interface ISignupEmailDomainPolicy {
  /** Resolves true when signups from the email's domain must be rejected. */
  isBlocked(email: string): Promise<boolean>;
}

const noopSignupEmailDomainPolicy: ISignupEmailDomainPolicy = {
  isBlocked: async () => false,
};

let hasLoggedMissingPrivateExtensions = false;

const isMissingPrivateExtension = (error: unknown, modulePath: string): boolean => {
  if (!(error instanceof Error)) return false;

  const moduleNotFoundError = error as NodeJS.ErrnoException;
  return moduleNotFoundError.code === "MODULE_NOT_FOUND" && error.message.includes(`'${modulePath}'`);
};

function load<T>(modulePath: string, exportName: string, fallback: T): T {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require(modulePath);
    return (mod[exportName] as T) ?? fallback;
  } catch (error) {
    if (isMissingPrivateExtension(error, modulePath)) {
      if (!hasLoggedMissingPrivateExtensions) {
        console.info("Optional AppSumo extensions are unavailable; AppSumo-specific features are disabled.");
        hasLoggedMissingPrivateExtensions = true;
      }
    } else {
      log_error(error);
    }
    return fallback;
  }
}

let activeAppSumoService: IAppSumoService =
  load("../private/services/appsumo-service", "AppSumoService", noopAppSumoService);

let activeAppSumoLtdEntitlementService: IAppSumoLtdEntitlementService =
  load("../private/services/appsumo-ltd-entitlement-service", "AppSumoLtdEntitlementService", noopAppSumoLtdEntitlementService);

let activeAppSumoMigrationService: IAppSumoMigrationService =
  load("../private/services/appsumo-migration-service", "AppSumoMigrationService", noopAppSumoMigrationService);

let activeSignupEmailDomainPolicy: ISignupEmailDomainPolicy =
  load("../private/shared/signup-email-domain-policy", "SignupEmailDomainPolicy", noopSignupEmailDomainPolicy);

export interface IPrivateExtensionsRegistration {
  appSumoService?: IAppSumoService;
  appSumoLtdEntitlementService?: IAppSumoLtdEntitlementService;
  appSumoMigrationService?: IAppSumoMigrationService;
  signupEmailDomainPolicy?: ISignupEmailDomainPolicy;
}

/**
 * Allows an addon (loaded via `loadAddonRouters`) to register private extension
 * implementations at runtime when `src/private/` is not present.
 */
export function registerPrivateExtensions(extensions: IPrivateExtensionsRegistration): void {
  if (extensions.appSumoService) activeAppSumoService = extensions.appSumoService;
  if (extensions.appSumoLtdEntitlementService) activeAppSumoLtdEntitlementService = extensions.appSumoLtdEntitlementService;
  if (extensions.appSumoMigrationService) activeAppSumoMigrationService = extensions.appSumoMigrationService;
  if (extensions.signupEmailDomainPolicy) activeSignupEmailDomainPolicy = extensions.signupEmailDomainPolicy;
}

export const appSumoService: IAppSumoService = {
  isAppSumoUser: (...args) => activeAppSumoService.isAppSumoUser(...args),
  getAppSumoPaddlePlanId: (...args) => activeAppSumoService.getAppSumoPaddlePlanId(...args),
  checkCampaignEligibility: (...args) => activeAppSumoService.checkCampaignEligibility(...args),
  getCountdownWidget: (...args) => activeAppSumoService.getCountdownWidget(...args),
  getBusinessPlanUserLimit: (...args) => activeAppSumoService.getBusinessPlanUserLimit(...args),
  applyAppSumoDiscount: (...args) => activeAppSumoService.applyAppSumoDiscount(...args),
};

export const appSumoLtdEntitlementService: IAppSumoLtdEntitlementService = {
  getEntitlementForUser: (...args) => activeAppSumoLtdEntitlementService.getEntitlementForUser(...args),
  getBusinessUnlockCodeCount: () => activeAppSumoLtdEntitlementService.getBusinessUnlockCodeCount(),
};

export const appSumoMigrationService: IAppSumoMigrationService = {
  checkAppSumoEligibility: (...args) => activeAppSumoMigrationService.checkAppSumoEligibility(...args),
  getAppSumoRecommendations: (...args) => activeAppSumoMigrationService.getAppSumoRecommendations(...args),
  getCountdownWidget: (...args) => activeAppSumoMigrationService.getCountdownWidget(...args),
  processAppSumoMigration: (...args) => activeAppSumoMigrationService.processAppSumoMigration(...args),
  sendMigrationNotifications: () => activeAppSumoMigrationService.sendMigrationNotifications(),
  getAppSumoAnalytics: () => activeAppSumoMigrationService.getAppSumoAnalytics(),
};

export const signupEmailDomainPolicy: ISignupEmailDomainPolicy = {
  isBlocked: (...args) => activeSignupEmailDomainPolicy.isBlocked(...args),
};
