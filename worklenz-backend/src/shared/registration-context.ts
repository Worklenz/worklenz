import { getDeploymentMode } from "./deployment-mode";

/**
 * Invite-first signup: a person who claims a valid invitation joins the inviter's team and no
 * organization, team or trial is created for them. Off by default so it can be rolled out (and
 * rolled back) per deployment without a migration: set INVITE_FIRST_SIGNUP=true to enable.
 */
export function isInviteFirstSignupEnabled(): boolean {
  return process.env.INVITE_FIRST_SIGNUP?.trim().toLowerCase() === "true";
}

/**
 * Lazy workspace creation: a signup that does not claim an invitation creates only the user. The
 * organization, team and trial are created when the person completes account setup. Requires
 * invite-first signup; set LAZY_WORKSPACE_SIGNUP=true to enable.
 */
export function isLazyWorkspaceSignupEnabled(): boolean {
  return isInviteFirstSignupEnabled() && process.env.LAZY_WORKSPACE_SIGNUP?.trim().toLowerCase() === "true";
}

/**
 * Email verification is off by default so installs without outbound email are unaffected.
 * Set EMAIL_VERIFICATION_ENABLED=true to send verification emails at signup.
 */
export function isEmailVerificationEnabled(): boolean {
  return process.env.EMAIL_VERIFICATION_ENABLED?.trim().toLowerCase() === "true";
}

/**
 * Adds the keys the register_* SQL functions read to the registration body:
 *   invite_first       - see isInviteFirstSignupEnabled
 *   lazy_workspace     - see isLazyWorkspaceSignupEnabled
 *   email_verification - marks a password account as one that must prove its address
 *   deployment_mode    - decides the license (self-hosted vs trial) at runtime
 */
export function withRegistrationContext<T extends object>(
  body: T,
): T & {
  invite_first: "true" | "false";
  lazy_workspace: "true" | "false";
  email_verification: "true" | "false";
  deployment_mode: string;
} {
  return {
    ...body,
    invite_first: isInviteFirstSignupEnabled() ? "true" : "false",
    lazy_workspace: isLazyWorkspaceSignupEnabled() ? "true" : "false",
    email_verification: isEmailVerificationEnabled() ? "true" : "false",
    deployment_mode: getDeploymentMode(),
  };
}
