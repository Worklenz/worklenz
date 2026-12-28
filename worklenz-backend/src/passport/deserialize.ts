import moment from "moment";
import db from "../config/db";
import {reevaluateDowngradeAfterInvitationAccepted} from "../services/plan-downgrade-service";
import {isRestrictedInTeam} from "../middlewares/read-only-member-middleware";
import {ISessionUser, isLoginRevoked} from "../shared/access-epoch";
import {log_error} from "../shared/utils";
import {IDeserializeCallback} from "../interfaces/deserialize-callback";
import {IPassportSession} from "../interfaces/passport-session";
import {resolveEntitlements, runShadowComparison} from "../shared/entitlements";
import {isEnforceMode} from "../shared/entitlements/gates";
import { getDeploymentMode, isSelfHostedDeployment } from "../shared/deployment-mode";
import { isEmailVerificationEnabled } from "../shared/registration-context";
import {enrichSessionWithTemplateCreateAccess} from "../shared/template-create-access";

async function setLastActive(id: string) {
  try {
    await db.query("UPDATE users SET last_active = CURRENT_TIMESTAMP WHERE id = $1;", [id]);
  } catch (error) {
    // ignored
  }
}

/**
 * Consumes the user's pending invitation to the workspace they are in and re-evaluates the
 * organization's seats. Resolves to true when an invitation was consumed. Never rejects.
 */
async function clearEmailInvitations(email: string, teamId: string): Promise<boolean> {
  try {
    const removed = await db.query("DELETE FROM email_invitations WHERE email = $1 AND team_id = $2;", [email, teamId]);
    if (!removed.rowCount) return false;
    await reevaluateDowngradeAfterInvitationAccepted(teamId);
    return true;
  } catch (error) {
    return false;
  }
}

const SESSION_QUERY = "SELECT deserialize_user($1) AS user;";

/**
 * Builds the session as if `teamId` were the user's active workspace, without switching them to it.
 * deserialize_user() reads users.active_team, so it is set inside a transaction that is always
 * rolled back. Calling the function itself keeps whichever definition this deployment has.
 * The caller must already have checked that the user is an active member of the workspace.
 */
async function querySessionInTeam(userId: string, teamId: string) {
  const client = await db.pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    await client.query("UPDATE users SET active_team = $2 WHERE id = $1;", [userId, teamId]);
    return await client.query(SESSION_QUERY, [userId]);
  } finally {
    try {
      await client.query("ROLLBACK");
    } catch (error) {
      // Never hand a connection with an open transaction back to the pool.
      broken = error as Error;
    }
    client.release(broken);
  }
}

async function loadSession(user: ISessionUser, done: IDeserializeCallback, teamId?: string) {
  try {
    if (!user || !user.id) {
      return done(null, null);
    }
    
    const {id} = user;
    if (await isLoginRevoked(user)) return done(null, null);

    const excludedSubscriptionTypes = ["TRIAL", "PADDLE"];
    const result = teamId ? await querySessionInTeam(id, teamId) : await db.query(SESSION_QUERY, [id]);
    if (result.rows.length) {
      const [data] = result.rows;
      if (data?.user) {
        const realExpiredDate = moment(data.user.valid_till_date).add(7, "days");
        data.user.is_expired = false;

        // deserialize_user() already resolves subscription_type/active_plan_trial
        // correctly (BUSINESS_TRIAL while an active trial is running, LIFE_TIME_DEAL
        // once it ends) — do not override it here based on the raw, permanent
        // subscription_status field, or a redeemed AppSumo code would cut the trial
        // short in every downstream check that reads req.user.

        data.user.is_member = !!data.user.team_member_id;
        // Only the workspace the user is really in; a session built for another one changes nothing.
        // Started now so it overlaps the queries below, and awaited before the session is returned.
        const consumingInvitation = !teamId ? clearEmailInvitations(data.user.email, data.user.team_id) : null;
        const passwordResult = await db.query(
          "SELECT (password IS NOT NULL AND btrim(password) <> '') AS has_password, (email_verified_at IS NOT NULL) AS email_verified, signed_up_via_invitation FROM users WHERE id = $1;",
          [data.user.id]
        );
        // Lets a request that grants lasting access prove its login was not revoked meanwhile.
        if (typeof user.access_epoch === "number") data.user.access_epoch = user.access_epoch;
        data.user.has_password = passwordResult.rows[0]?.has_password === true;
        data.user.email_verified = passwordResult.rows[0]?.email_verified === true;
        data.user.signed_up_via_invitation = passwordResult.rows[0]?.signed_up_via_invitation === true;
        data.user.email_verification_enabled = isEmailVerificationEnabled();
        const isFreePlan =
          data.user.subscription_type === "FREE" ||
          String(data.user.subscription_status || "").toLowerCase() === "free";
        if (!isFreePlan && excludedSubscriptionTypes.includes(data.user.subscription_type)) {
          data.user.is_expired = realExpiredDate.isBefore(moment(), "days");
        }

        await enrichSessionWithTemplateCreateAccess(data.user as IPassportSession);

        try {
          // Additive: resolved plan entitlements, plus shadow comparison against the legacy checks.
          // Gates still use the legacy fields until Phase 2; this must never affect authentication.
          const entitlements = resolveEntitlements(data.user);
          data.user.entitlements = {
            tier: entitlements.tier,
            features: entitlements.features,
            guest_limit: entitlements.guestLimit,
            seat_limit: entitlements.seatLimit,
            primary_source: entitlements.primarySource,
            enforced: isEnforceMode(),
          };
          runShadowComparison(data.user, entitlements);
        } catch {
          // ignored
        }

        // This UI hint is derived server-side. Protected APIs independently
        // enforce the same rule, so browser storage cannot elevate access.
        data.user.business_features_enabled = isSelfHostedDeployment();
        data.user.deployment_mode = getDeploymentMode();

        void setLastActive(data.user.id);
        // Consuming the invitation makes this member countable, and the re-evaluation can restrict
        // them. The session above was read before that, so refresh its read-only state, or the
        // read-only guard would authorize this request with the old value.
        if (consumingInvitation && await consumingInvitation) {
          try {
            data.user.is_read_only = await isRestrictedInTeam(
              data.user.id, data.user.team_id, !!data.user.owner, !!data.user.is_admin
            );
          } catch (error) {
            log_error(error);
            // Fail closed: the flag read earlier may be stale. Owners and admins never get here,
            // because isRestrictedInTeam() returns for them without querying.
            data.user.is_read_only = true;
          }
        }

        return done(null, data.user as IPassportSession);
      }
    }
    return done(null, null);
  } catch (error) {
    return done(error, null);
  }
}

/**
 * Check whether the user still exists on the database. Passport chooses what to pass in from the
 * number of parameters, so this must keep exactly two: a third one makes it send the request first.
 */
export async function deserialize(user: ISessionUser, done: IDeserializeCallback) {
  return loadSession(user, done);
}

/** The session for one of the user's workspaces, without switching them to it. */
export async function deserializeInTeam(user: { id: string | null }, teamId: string, done: IDeserializeCallback) {
  return loadSession(user, done, teamId);
}
