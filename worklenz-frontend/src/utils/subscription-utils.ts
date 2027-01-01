import { ISUBSCRIPTION_TYPE } from '@/shared/constants';
import { ILocalSession } from '@/types/auth/local-session.types';

/** Once an AppSumo/LTD account redeems this many codes they unlock Business Plan features. */
const APPSUMO_BUSINESS_UNLOCK_CODE_COUNT = 5;

const isTruthyFlag = (value: unknown): boolean =>
  value === true || value === 1 || value === 'true' || value === 't';

/**
 * AppSumo Business (5+ codes / eligible / Business Plan name / override) — not AppSumo Pro.
 */
export const isAppSumoBusiness = (session: ILocalSession | null): boolean => {
  if (!session || session.subscription_type !== ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL) return false;
  if (isTruthyFlag(session.business_plan_override)) return true;
  if (isTruthyFlag(session.appsumo_business_eligible)) return true;
  if ((session.redeemed_codes_count ?? 0) >= APPSUMO_BUSINESS_UNLOCK_CODE_COUNT) return true;
  const planName = session.plan_name?.toLowerCase() || '';
  return planName === 'business plan' || planName.includes('business');
};

/**
 * Checks if user has access to business features (client portal, project finance)
 * PADDLE users with business or enterprise plans, ANNUAL_BUSINESS users, SELF_HOSTED users,
 * users on active Business plan trials, manual overrides, and AppSumo Business (5+ codes) have access.
 * AppSumo Pro (LTD with fewer than 5 codes) does not.
 */
export const hasBusinessFeatureAccess = (session: ILocalSession | null): boolean => {
  if (!session) return false;

  // Self-hosted deployments include Business features. The backend provides
  // this UI hint and remains the enforcement point for protected APIs.
  if (session.business_features_enabled === true) {
    return true;
  }

  // PRIORITY 1: Manual override flag (highest priority)
  if (isTruthyFlag(session.business_plan_override)) {
    return true;
  }

  // AppSumo Business unlocks Business features; AppSumo Pro does not —
  // but AppSumo Pro may still be on an official Business plan trial below.
  if (
    session.subscription_type === ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL &&
    isAppSumoBusiness(session)
  ) {
    return true;
  }

  // Active Business and Enterprise plan trials include Business features
  if (
    (session.active_plan_trial === 'BUSINESS_LARGE' || session.active_plan_trial === 'ENTERPRISE') &&
    session.plan_trial_end_date
  ) {
    const trialEndDate = new Date(session.plan_trial_end_date);
    if (trialEndDate > new Date()) {
      return true;
    }
  }

  // Check for Business trial subscription type (from deserialize_user)
  if (session.subscription_type === 'BUSINESS_TRIAL') {
    return true;
  }

  // ANNUAL_BUSINESS subscription type qualifies
  if (session.subscription_type === ISUBSCRIPTION_TYPE.ANNUAL_BUSINESS) {
    return true;
  }

  // SELF_HOSTED users have the same privileges as business plan users
  if (session.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED) {
    return true;
  }

  // Only PADDLE subscription type qualifies for plan-based access
  if (session.subscription_type !== ISUBSCRIPTION_TYPE.PADDLE) {
    return false;
  }

  // Check if plan_name indicates business or enterprise plan
  const planName = session.plan_name?.toLowerCase() || '';
  return planName.includes('business') || planName.includes('enterprise');
};

/**
 * Features the legacy UI gated behind Business. When the backend is not enforcing entitlements
 * (session.entitlements.enforced is false), canUseFeature() falls back to
 * hasBusinessFeatureAccess() for these and treats every other feature as open, exactly as before.
 */
const LEGACY_BUSINESS_FEATURES = new Set([
  'client_portal',
  'client_portal_branding',
  'client_portal_invoices',
  'finance_module',
  'slack_integration',
  'restrict_task_creation',
  'planner_schedule_edit',
  'planner_timeline',
  'planner_workload',
  'gantt_edit',
  'roadmap_layout',
  'task_export',
  'advanced_reporting',
]);

/**
 * Features the backend decides from resolved entitlements even while it is not enforcing them
 * (mirrors `alwaysEnforce` in the backend feature registry). The client portal is Pro and
 * Business, which the legacy "Business only" check cannot express.
 */
const ALWAYS_ENFORCED_FEATURES = new Set([
  'planner_schedule',
  'client_portal',
  'client_portal_requests',
  'client_portal_chats',
  'client_portal_services',
  'client_portal_invoices',
  'project_docs',
  'phase_assignee',
  'csv_import',
]);

/**
 * Can the current session use a feature? Follows the backend's resolved entitlements once it is
 * enforcing them; until then it reproduces the legacy plan checks, or the caller's `legacy` rule.
 */
export const canUseFeature = (
  session: ILocalSession | null,
  feature: string,
  legacy?: (session: ILocalSession) => boolean
): boolean => {
  if (!session) return false;
  const entitlements = session.entitlements;
  if (entitlements && (entitlements.enforced || ALWAYS_ENFORCED_FEATURES.has(feature))) {
    return entitlements.features.includes(feature);
  }
  if (!entitlements && ['project_docs', 'phase_assignee', 'csv_import'].includes(feature)) {
    if (session.deployment_mode === 'self_hosted' || hasBusinessFeatureAccess(session)) return true;
    if (session.subscription_type === 'PLAN_TRIAL') {
      return /^(PRO|BUSINESS|ENTERPRISE)/i.test(session.active_plan_trial ?? '');
    }
    return ['ANNUAL_PRO', 'PADDLE', 'CUSTOM', 'CREDIT', 'LIFE_TIME_DEAL', 'ENTERPRISE_TRIAL'].includes(session.subscription_type ?? '');
  }
  // `legacy` keeps today's behavior for gates that differ from "Business only" (not in the set above).
  if (legacy) return legacy(session);
  return LEGACY_BUSINESS_FEATURES.has(feature) ? hasBusinessFeatureAccess(session) : true;
};

/**
 * Checks if user is on a business plan specifically
 */
export const isBusinessPlan = (session: ILocalSession | null): boolean => {
  if (!session) return false;

  // PRIORITY 1: Manual override flag (highest priority)
  if (isTruthyFlag(session.business_plan_override)) {
    return true;
  }

  // AppSumo Business counts as Business; AppSumo Pro does not.
  if (session.subscription_type === ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL) {
    return isAppSumoBusiness(session);
  }

  // Check for active Business plan trial
  if (session.subscription_type === 'BUSINESS_TRIAL') {
    return true;
  }

  if (session.active_plan_trial === 'BUSINESS_LARGE' && session.plan_trial_end_date) {
    const trialEndDate = new Date(session.plan_trial_end_date);
    if (trialEndDate > new Date()) {
      return true;
    }
  }

  // ANNUAL_BUSINESS is considered a business plan
  if (session.subscription_type === ISUBSCRIPTION_TYPE.ANNUAL_BUSINESS) {
    return true;
  }

  // SELF_HOSTED users are considered to have business plan privileges
  if (session.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED) {
    return true;
  }

  if (session.subscription_type !== ISUBSCRIPTION_TYPE.PADDLE) {
    return false;
  }

  const planName = session.plan_name?.toLowerCase() || '';
  return planName.includes('business');
};

/**
 * Checks if user is on an enterprise plan specifically
 */
export const isEnterprisePlan = (session: ILocalSession | null): boolean => {
  if (!session) return false;

  // SELF_HOSTED users are considered to have enterprise plan privileges
  if (session.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED) {
    return true;
  }

  if (session.subscription_type !== ISUBSCRIPTION_TYPE.PADDLE) {
    return false;
  }

  const planName = session.plan_name?.toLowerCase() || '';
  return planName.includes('enterprise');
};

/**
 * Checks if user is on a free plan
 */
export const isFreeUser = (session: ILocalSession | null): boolean => {
  if (!session) return true;
  return session.subscription_type === ISUBSCRIPTION_TYPE.FREE;
};

type TimeTrackingFeature = 'time_logging' | 'live_timer';

const canUseProTimeFeature = (
  session: ILocalSession | null,
  feature: TimeTrackingFeature
): boolean => canUseFeature(session, feature, currentSession => !isFreeUser(currentSession));

/** Effective time-logging access, falling back to the legacy non-Free-plan gate when needed. */
export const canUseTimeLogging = (session: ILocalSession | null): boolean =>
  canUseProTimeFeature(session, 'time_logging');

/** Effective live-timer access, falling back to the legacy non-Free-plan gate when needed. */
export const canUseLiveTimer = (session: ILocalSession | null): boolean =>
  canUseProTimeFeature(session, 'live_timer');

/**
 * True when a trial license is past the grace period. Free plans are not expired trials.
 */
export const isExpiredTrialSession = (session: ILocalSession | null): boolean => {
  if (!session) return false;
  if (
    session.subscription_type === ISUBSCRIPTION_TYPE.FREE ||
    session.subscription_status?.toLowerCase() === 'free'
  ) {
    return false;
  }
  if (session.subscription_type !== ISUBSCRIPTION_TYPE.TRIAL) return false;
  if (session.is_expired) return true;

  const expireDateStr = session.valid_till_date || session.trial_expire_date;
  if (!expireDateStr) return false;
  const expiryDate = new Date(expireDateStr);
  if (Number.isNaN(expiryDate.getTime())) return false;
  const diffDays = Math.ceil((Date.now() - expiryDate.getTime()) / (1000 * 60 * 60 * 24));
  return diffDays > 7;
};

/**
 * Get the subscription plan type for display purposes
 */
export const getSubscriptionPlanType = (session: ILocalSession | null): string => {
  if (!session) return 'Unknown';

  // Check for plan trials first
  if (session.subscription_type === 'BUSINESS_TRIAL') {
    return 'Business Trial';
  }
  if (session.subscription_type === 'ENTERPRISE_TRIAL') {
    return 'Enterprise Trial';
  }
  if (session.subscription_type === 'PLAN_TRIAL') {
    return `${session.trial_plan_display_name || 'Plan'} Trial`;
  }

  switch (session.subscription_type) {
    case ISUBSCRIPTION_TYPE.FREE:
      return 'Free';
    case ISUBSCRIPTION_TYPE.TRIAL:
      return 'Trial';
    case ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL:
      return 'Lifetime Deal';
    case ISUBSCRIPTION_TYPE.CUSTOM:
      return 'Custom';
    case ISUBSCRIPTION_TYPE.CREDIT:
      return 'Credit';
    case ISUBSCRIPTION_TYPE.ANNUAL_PRO:
      return 'Annual Pro';
    case ISUBSCRIPTION_TYPE.ANNUAL_BUSINESS:
      return 'Annual Business';
    case ISUBSCRIPTION_TYPE.SELF_HOSTED:
      return 'Self Hosted';
    case ISUBSCRIPTION_TYPE.PADDLE:
      const planName = session.plan_name?.toLowerCase() || '';
      if (planName.includes('business')) return 'Business';
      if (planName.includes('enterprise')) return 'Enterprise';
      if (planName.includes('pro')) return 'Pro';
      return 'Paddle';
    default:
      return 'Unknown';
  }
};

/**
 * Checks if user is currently on a plan-specific trial
 */
export const isOnPlanTrial = (session: ILocalSession | null): boolean => {
  if (!session) return false;
  return Boolean(
    session.is_plan_trial || (session.active_plan_trial && session.plan_trial_end_date)
  );
};

/**
 * Gets the number of days remaining in a plan trial
 */
export const getPlanTrialDaysRemaining = (session: ILocalSession | null): number => {
  if (!session?.plan_trial_end_date) return 0;

  const endDate = new Date(session.plan_trial_end_date);
  const today = new Date();
  const diffTime = endDate.getTime() - today.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  return Math.max(0, diffDays);
};

/**
 * Checks if user is on a Business plan trial specifically
 */
export const isOnBusinessTrial = (session: ILocalSession | null): boolean => {
  if (!session) return false;
  return (
    session.subscription_type === 'BUSINESS_TRIAL' ||
    (session.active_plan_trial === 'BUSINESS_LARGE' && Boolean(session.plan_trial_end_date))
  );
};

/**
 * Gets trial expiration message
 */
export const getTrialExpirationMessage = (session: ILocalSession | null): string | null => {
  if (!isOnPlanTrial(session)) return null;

  const daysRemaining = getPlanTrialDaysRemaining(session);
  const planName = session?.trial_plan_display_name || 'Plan';

  if (daysRemaining === 0) {
    return `Your ${planName} trial expires today`;
  } else if (daysRemaining === 1) {
    return `Your ${planName} trial expires tomorrow`;
  } else if (daysRemaining <= 3) {
    return `Your ${planName} trial expires in ${daysRemaining} days`;
  }

  return null;
};

/**
 * Checks if user should be restricted from setting project health
 * NOTE: Project health is now available to all users regardless of subscription plan
 */
export const shouldRestrictProjectHealth = (session: ILocalSession | null): boolean => {
  // No restrictions - all users can access project health
  return false;
};

export const isLtdUpgradePathEnabled = () => import.meta.env.VITE_LTD_UPGRADE_PATH_V2 === 'true';

export const shouldShowNavbarUpgrade = (session: ILocalSession | null): boolean => {
  if (!session || session.deployment_mode === 'self_hosted') return false;
  if (session.subscription_type === ISUBSCRIPTION_TYPE.TRIAL) return true;
  if (!isLtdUpgradePathEnabled() || hasBusinessFeatureAccess(session)) return false;
  return session.subscription_type === ISUBSCRIPTION_TYPE.FREE || isAppSumoUser(session);
};

const LIFETIME_KEYWORDS = ['appsumo', 'life_time_deal', 'lifetime', 'life time'];

/**
 * Checks if a user is on an AppSumo / lifetime deal (LTD) plan.
 * Centralized detection used across layouts and promotional surfaces.
 */
export const isAppSumoUser = (
  session: ILocalSession | null,
  billingInfo?: { plan_name?: string; subscription_type?: string } | null
): boolean => {
  const fields = [
    billingInfo?.plan_name,
    billingInfo?.subscription_type,
    session?.subscription_type,
    session?.subscription_status,
  ].map(value => value?.toLowerCase() ?? '');

  return fields.some(field => LIFETIME_KEYWORDS.some(keyword => field.includes(keyword)));
};

/**
 * Checks if an AppSumo/LTD user should still see promotional upsell surfaces
 * (the promo popup, the notification drawer banner) nudging them to upgrade
 * to Business Plan. Once a user has already redeemed enough codes to be on
 * Business Plan, that promo is backwards, so this excludes them even though
 * isAppSumoUser() (used elsewhere for LTD-specific UI, unrelated to this
 * promo) still correctly reports them as an LTD account.
 */
export const shouldShowAppSumoPromo = (
  session: ILocalSession | null,
  billingInfo?: {
    plan_name?: string;
    subscription_type?: string;
    redeemed_codes_count?: number;
  } | null
): boolean => {
  if (!isAppSumoUser(session, billingInfo)) return false;

  const redeemedCodesCount = billingInfo?.redeemed_codes_count ?? session?.redeemed_codes_count ?? 0;
  const planName = billingInfo?.plan_name ?? session?.plan_name;

  return redeemedCodesCount < APPSUMO_BUSINESS_UNLOCK_CODE_COUNT && planName !== 'Business Plan';
};

/**
 * Checks if user should be restricted from using the billable feature.
 * Billable tracking is a Business-plan feature (same as client portal / project finance),
 * so it uses the same access check as those features.
 */
export const shouldRestrictBillableFeature = (session: ILocalSession | null): boolean => {
  return !hasBusinessFeatureAccess(session);
};

/**
 * Has the team used every purchased seat? Per-user (Paddle Billing) plans are capped by what was
 * bought on every tier, Business included. Other plans keep the older rule where Business is not
 * blocked by the client-side count (the backend still enforces).
 */
export const hasReachedSeatLimit = (
  session: ILocalSession | null,
  billing:
    | {
        total_used?: number | null;
        total_seats?: number | null;
        effective_seat_limit?: number | null;
        billing_provider?: string | null;
      }
    | null
    | undefined
): boolean => {
  const seats = billing?.effective_seat_limit ?? billing?.total_seats ?? 0;
  if (!(seats > 0)) return false;
  if ((billing?.total_used ?? 0) < seats) return false;
  if (billing?.billing_provider === 'paddle_billing') return true;
  return !hasBusinessFeatureAccess(session);
};

/** True on a self-hosted deployment, where cloud-only features do not exist. */
export const isSelfHostedSession = (session: ILocalSession | null | undefined): boolean =>
  session?.deployment_mode === 'self_hosted' ||
  session?.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED;
