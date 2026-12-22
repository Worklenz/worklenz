export type DeploymentMode = "cloud" | "self_hosted";

const SELF_HOSTED_MODE = "self_hosted";

/**
 * This public repository is self-hosted by default. Cloud licensing remains
 * an explicit opt-in for private multi-tenant deployments.
 */
export function getDeploymentMode(): DeploymentMode {
  const configuredMode = process.env.WORKLENZ_DEPLOYMENT_MODE?.trim().toLowerCase();

  if (!configuredMode || configuredMode === SELF_HOSTED_MODE) {
    return SELF_HOSTED_MODE;
  }

  if (configuredMode === "cloud") {
    return "cloud";
  }

  throw new Error(
    "WORKLENZ_DEPLOYMENT_MODE must be either self_hosted or cloud",
  );
}

/** Returns whether this instance includes self-hosted Business entitlements. */
export function isSelfHostedDeployment(): boolean {
  return getDeploymentMode() === SELF_HOSTED_MODE;
}

/**
 * Returns whether member and guest limits must be skipped. A self-hosted deployment
 * is licensed at the deployment level, so the organization's license row (which may
 * be a stale trial) must not apply them.
 */
export function isSelfHostedLicense(
  subscriptionData: { subscription_type?: string; license_type_key?: string } | null | undefined,
): boolean {
  return (
    isSelfHostedDeployment() ||
    subscriptionData?.subscription_type === "SELF_HOSTED" ||
    subscriptionData?.license_type_key === "SELF_HOSTED"
  );
}
