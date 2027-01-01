import { LINK_REFUSED_MESSAGE, linkGoogleAtSignIn } from "../../shared/link-oauth-provider";
import { withRegistrationContext } from "../../shared/registration-context";
import GoogleStrategy from "passport-google-oauth20";
import { sendWelcomeEmail } from "../../shared/email-templates";
import { log_error } from "../../shared/utils";
import db from "../../config/db";
import { ERROR_KEY } from "./passport-constants";
import { getBlockedSignupEmailMessage, isSignupEmailDomainBlocked } from "../../shared/signup-email-domain-policy";
import { Request } from "express";
import { reevaluateDowngradeAfterInvitedSignup } from "../../services/plan-downgrade-service";

async function handleGoogleLogin(req: Request, _accessToken: string, _refreshToken: string, profile: GoogleStrategy.Profile, done: GoogleStrategy.VerifyCallback) {
  try {
    if (!profile._json.email_verified) {
      return done(null, false, { message: "Google email is not verified." });
    }
    const body: any = profile;
    if (Array.isArray(profile.emails) && profile.emails.length) body.email = profile.emails[0].value;
    if (Array.isArray(profile.photos) && profile.photos.length) body.picture = profile.photos[0].value;

    // If the user came from an invitation, this exists
    const state = JSON.parse(req.query.state as string || "{}");
    if (state) {
      body.team = state.team;
      body.member_id = state.teamMember;
    }

    const q1 = `SELECT id, google_id, name, email, active_team
                FROM users
                WHERE (google_id = $1 OR LOWER(email) = LOWER(TRIM($2)))
                  AND is_deleted = FALSE;`;
    const result1 = await db.query(q1, [body.id, body.email]);

    if (result1.rowCount) { // Login
      const [user] = result1.rows;

      // Link Google account if user signed up with email/password but google_id is not set
      if (!user.google_id && body.id) {
        const link = await linkGoogleAtSignIn(user.id, body.id);
        if (link === "refused") return done(null, false, { message: req.flash(ERROR_KEY, LINK_REFUSED_MESSAGE) as any });
        if (link === "linked") user.google_id = body.id;
      }

      // Update active team of users who came from an invitation
      try {
        await db.query("SELECT set_active_team($1, $2);", [user.id || null, state.team || null]);
      } catch (error) {
        log_error(error, user);
      }

      if (user)
        return done(null, user);

      return done(null, false, { message: "User not found" });
    }

    // Suspended accounts must only be restored through a support-led review.
    const deletedCheck = await db.query(
      "SELECT id, email FROM users WHERE LOWER(email) = LOWER($1) AND is_deleted = TRUE;",
      [body.email]
    );

    if (deletedCheck.rowCount) {
      return done(null, false, { message: req.flash(ERROR_KEY, "This account is unavailable. Please contact support.") });
    }

    if (await isSignupEmailDomainBlocked(body.email))
      return done(null, false, { message: req.flash(ERROR_KEY, getBlockedSignupEmailMessage(req.headers["accept-language"])) });

    // Register new user
    const q2 = `SELECT register_google_user($1) AS user;`;
    const result2 = await db.query(q2, [JSON.stringify(withRegistrationContext(body))]);
    const [data] = result2.rows;

    // An invited signup consumes its invitations inside register_google_user.
    await reevaluateDowngradeAfterInvitedSignup(data.user.id);
    sendWelcomeEmail(data.user.email, body.displayName);
    return done(null, data.user, { message: "User successfully logged in" });
  } catch (error: any) {
    if (error.message?.includes("ERROR_SIGNUP_EMAIL_DOMAIN_BLOCKED"))
      return done(null, false, { message: req.flash(ERROR_KEY, getBlockedSignupEmailMessage(req.headers["accept-language"])) });
    console.error("[Google OAuth] handleGoogleLogin CAUGHT ERROR:");
    console.error("[Google OAuth] error:", error);
    console.error("[Google OAuth] message:", error?.message);
    console.error("[Google OAuth] code:", error?.code);
    console.error("[Google OAuth] stack:", error?.stack);
    console.error("[Google OAuth] typeof error:", typeof error);
    console.error("[Google OAuth] JSON:", JSON.stringify(error, Object.getOwnPropertyNames(error || {})));
    log_error(error);
    return done(error);
  }
}

/**
 * Passport strategy for authenticate with google
 * http://www.passportjs.org/packages/passport-google-oauth20/
 */
const googleClientId = process.env.GOOGLE_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
const googleCallbackUrl = process.env.GOOGLE_CALLBACK_URL;

const GoogleLogin =
  googleClientId &&
  googleClientId !== "disabled" &&
  googleClientSecret &&
  googleClientSecret !== "disabled" &&
  googleCallbackUrl
  ? new GoogleStrategy.Strategy(
      {
        clientID: googleClientId,
        clientSecret: googleClientSecret,
        callbackURL: googleCallbackUrl,
        passReqToCallback: true
      },
      (req, _accessToken, _refreshToken, profile, done) =>
        void handleGoogleLogin(req, _accessToken, _refreshToken, profile, done)
    )
  : null;

export default GoogleLogin;
