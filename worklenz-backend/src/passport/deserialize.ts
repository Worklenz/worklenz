import moment from "moment";
import db from "../config/db";
import {IDeserializeCallback} from "../interfaces/deserialize-callback";
import {IPassportSession} from "../interfaces/passport-session";
import {resolveEntitlements, runShadowComparison} from "../shared/entitlements";
import {isEnforceMode} from "../shared/entitlements/gates";
import { getDeploymentMode, isSelfHostedDeployment } from "../shared/deployment-mode";
import { isEmailVerificationEnabled } from "../shared/email-verification";
import {enrichSessionWithTemplateCreateAccess} from "../shared/template-create-access";

async function setLastActive(id: string) {
  try {
    await db.query("UPDATE users SET last_active = CURRENT_TIMESTAMP WHERE id = $1;", [id]);
  } catch (error) {
    // ignored
  }
}

async function clearEmailInvitations(email: string, teamId: string) {
  try {
    await db.query("DELETE FROM email_invitations WHERE email = $1 AND team_id = $2;", [email, teamId]);
  } catch (error) {
    // ignored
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

async function loadSession(user: { id: string | null }, done: IDeserializeCallback, teamId?: string) {
  try {
    if (!user || !user.id) {
      return done(null, null);
    }
    
    const {id} = user;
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
        const passwordResult = await db.query(
          "SELECT (password IS NOT NULL AND btrim(password) <> '') AS has_password, (email_verified_at IS NOT NULL) AS email_verified FROM users WHERE id = $1;",
          [data.user.id]
        );
        data.user.has_password = passwordResult.rows[0]?.has_password === true;
        data.user.email_verified = passwordResult.rows[0]?.email_verified === true;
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
        // Only the workspace the user is really in; a session built for another one changes nothing.
        if (!teamId) void clearEmailInvitations(data.user.email, data.user.team_id);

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
export async function deserialize(user: { id: string | null }, done: IDeserializeCallback) {
  return loadSession(user, done);
}

/** The session for one of the user's workspaces, without switching them to it. */
export async function deserializeInTeam(user: { id: string | null }, teamId: string, done: IDeserializeCallback) {
  return loadSession(user, done, teamId);
}
