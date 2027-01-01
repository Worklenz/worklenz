import { NextFunction, Request, Response } from "express";
import { isSelfHostedDeployment } from "../deployment-mode";
import { hasBusinessPlanAccess } from "../../middlewares/subscription-middleware";
import { checkTeamSubscriptionStatus } from "../../shared/paddle-utils";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import { FEATURE_REGISTRY, FeatureKey } from "./feature-registry";
import { hasFeature, resolveEntitlements, tierAtLeast } from "./resolve-entitlements";
import { log_error } from "../utils";

/**
 * Feature gates. Routes and controllers ask "can this account use <feature>?" instead of
 * inspecting subscription_type / plan_name.
 *
 * ENTITLEMENTS_ENFORCE=on  -> decisions come from the entitlements registry
 * otherwise (default)       -> decisions replicate the legacy checks, so introducing the gates
 *                             changes nothing until the flag is flipped after shadow review.
 */

export function isEnforceMode(): boolean {
  return (process.env.ENTITLEMENTS_ENFORCE ?? "off").toLowerCase() === "on";
}

/**
 * Compare the legacy Business-access decision against `tierAtLeast(resolveEntitlements(...), "business")`
 * when `ENTITLEMENTS_SHADOW_LOG === "true"`. No-op when disabled.
 */
export function shadowCompareBusinessAccess(
  subscriptionData: any,
  context?: string,
  legacyDecision?: boolean,
): { mismatch: boolean; legacy: boolean; entitlements: boolean } | null {
  if (process.env.ENTITLEMENTS_SHADOW_LOG !== "true" || !subscriptionData) {
    return null;
  }

  try {
    const legacy = legacyDecision ?? hasBusinessPlanAccess(subscriptionData);
    const resolved = resolveEntitlements(subscriptionData);
    const entitlements = tierAtLeast(resolved, "business");
    const mismatch = legacy !== entitlements;

    if (mismatch) {
      console.warn(
        "[entitlements-shadow]",
        JSON.stringify({
          context: context ?? "business_access",
          legacy,
          entitlements,
          subscription_type: subscriptionData.subscription_type,
          plan_name: subscriptionData.plan_name,
          tier: resolved.tier,
          primarySource: resolved.primarySource,
          owner_id: subscriptionData.owner_id,
          team_id: subscriptionData.team_id,
        }),
      );
    }

    return { mismatch, legacy, entitlements };
  } catch {
    return null;
  }
}

/**
 * Legacy-equivalent decision. Before the registry only Business-tier features were gated (by
 * hasBusinessPlanAccess); everything else was open.
 */
function legacyAllows(feature: FeatureKey, subscriptionData: any): boolean {
  if (FEATURE_REGISTRY[feature].minTier !== "business") return true;
  const legacy = hasBusinessPlanAccess(subscriptionData);
  shadowCompareBusinessAccess(subscriptionData, `feature:${feature}`, legacy);
  return legacy;
}

/** Can a session user / subscription-status row use the feature? */
export function canUseFeature(subscriptionData: any, feature: FeatureKey): boolean {
  if (!subscriptionData) return false;
  if (isEnforceMode() || FEATURE_REGISTRY[feature].alwaysEnforce) {
    return hasFeature(resolveEntitlements(subscriptionData), feature);
  }
  return legacyAllows(feature, subscriptionData);
}

/**
 * Team-scoped check for controllers that only have a team id. Pass `legacy` when the old check
 * differs from "Business-only", so default (non-enforce) behavior is preserved exactly.
 */
export async function teamCanUseFeature(
  teamId: string | null | undefined,
  feature: FeatureKey,
  legacy?: (subscriptionData: any) => boolean | Promise<boolean>,
): Promise<boolean> {
  if (!teamId) return false;
  if (isSelfHostedDeployment()) return true;
  const subscriptionData = await checkTeamSubscriptionStatus(teamId);
  if (!subscriptionData) return false;
  if (!isEnforceMode() && legacy && !FEATURE_REGISTRY[feature].alwaysEnforce) return legacy(subscriptionData);
  return canUseFeature(subscriptionData, feature);
}

export function upgradeMessage(feature: FeatureKey): string {
  const tier = FEATURE_REGISTRY[feature].minTier;
  const label = tier.charAt(0).toUpperCase() + tier.slice(1);
  return `This feature requires a ${label} plan`;
}

/**
 * Express middleware for session-authenticated routes (replaces requireBusinessPlan).
 * Pass `legacy` when the pre-entitlement check differed from the registry's
 * Business-only legacy fallback; it is used only while entitlement enforcement is off.
 */
export const requireFeature = (
  feature: FeatureKey,
  legacy?: (subscriptionData: any) => boolean,
) =>
  (req: IWorkLenzRequest, res: IWorkLenzResponse, next: () => void): void => {
    if (!req.user) {
      res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
      return;
    }
    const useLegacy = !isEnforceMode() && !FEATURE_REGISTRY[feature].alwaysEnforce && !!legacy;
    const allowed = useLegacy ? legacy?.(req.user) === true : canUseFeature(req.user, feature);
    if (!allowed) {
      res.status(403).send(new ServerResponse(false, null, upgradeMessage(feature)));
      return;
    }
    next();
  };

/**
 * Feature check against the project's workspace, for use after verifyProjectAccess. When that
 * middleware switches the request to the project's workspace, the plan fields on req.user still
 * describe the workspace it arrived in, so the plan is then looked up by team.
 */
export async function canUseFeatureInProject(req: IWorkLenzRequest, feature: FeatureKey): Promise<boolean> {
  if (!req.switchedWorkspace) return canUseFeature(req.user, feature);
  return teamCanUseFeature(req.user?.team_id, feature);
}

/** requireFeature for project-scoped routes; mount it after verifyProjectAccess. */
export const requireProjectWorkspaceFeature = (feature: FeatureKey) =>
  async (req: IWorkLenzRequest, res: IWorkLenzResponse, next: () => void): Promise<void> => {
    if (!req.user) {
      res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
      return;
    }
    try {
      if (!(await canUseFeatureInProject(req, feature))) {
        res.status(403).send(new ServerResponse(false, null, upgradeMessage(feature)));
        return;
      }
    } catch (error) {
      log_error(error);
      res.status(500).send(new ServerResponse(false, null, "Could not check your plan"));
      return;
    }
    next();
  };

/** Like requireFeature, but passes when the plan grants at least one of the features. */
export const requireAnyFeature = (features: FeatureKey[]) =>
  (req: IWorkLenzRequest, res: IWorkLenzResponse, next: () => void): void => {
    if (!req.user) {
      res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
      return;
    }
    if (!features.some((feature) => canUseFeature(req.user, feature))) {
      res.status(403).send(new ServerResponse(false, null, upgradeMessage(features[0])));
      return;
    }
    next();
  };

/**
 * Middleware for team-scoped requests authenticated by x-client-token (client portal), where
 * req.user is empty. Resolves the plan from req.organizationId (the client's team_id).
 */
export const requireFeatureForOrganization = (feature: FeatureKey) =>
  async (req: Request & { organizationId?: string }, res: Response, next: NextFunction): Promise<Response | void> => {
    // Preserve the self-hosted Business grant from requireBusinessPlanForOrganization.
    if (isSelfHostedDeployment()) return next();

    const teamId = req.organizationId;
    if (!teamId) return res.status(401).send(new ServerResponse(false, null, "Unauthorized"));

    const subscriptionData = await checkTeamSubscriptionStatus(teamId);
    if (!subscriptionData || !canUseFeature(subscriptionData, feature)) {
      return res.status(403).send(new ServerResponse(false, null, upgradeMessage(feature)));
    }
    return next();
  };

/**
 * Does the account's plan lift the AppSumo (LTD) member cap? Invite and accept paths used to repeat
 * the "is this a Business plan" check inline (nine copies); they all ask this instead.
 *
 * - Paddle Billing plans are sold by seat, so the purchased quantity is the cap (enforced through
 *   getTeamMemberSeatLimit) and the LTD cap must not also apply.
 * - Enforcing: Business tier or above in the resolved entitlements.
 * - Otherwise: the legacy checks, unchanged.
 */
export function planLiftsLtdMemberLimit(subscriptionData: any): boolean {
  if (!subscriptionData) return false;
  if (subscriptionData.billing_provider === "paddle_billing") return true;
  if (isEnforceMode()) return tierAtLeast(resolveEntitlements(subscriptionData), "business");
  const legacy =
    subscriptionData.subscription_type === "ANNUAL_BUSINESS" ||
    Boolean(subscriptionData.plan_name?.toLowerCase().includes("business")) ||
    subscriptionData.business_plan_override === true ||
    subscriptionData.appsumo_business_eligible === true;
  shadowCompareBusinessAccess(subscriptionData, "planLiftsLtdMemberLimit", legacy);
  return legacy;
}
