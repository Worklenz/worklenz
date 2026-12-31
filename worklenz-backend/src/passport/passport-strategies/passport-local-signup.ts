import { isEmailVerificationEnabled, withRegistrationContext } from "../../shared/registration-context";
import { verifyRegistrationInvitationToken } from "../../shared/registration-invitation-token";
import bcrypt from "bcrypt";
import { Strategy as LocalStrategy } from "passport-local";

import { DEFAULT_ERROR_MESSAGE } from "../../shared/constants";
import { sendWelcomeEmail } from "../../shared/email-templates";
import { sendEmailVerification } from "../../shared/email-verification";
import { log_error, sanitizePlainText } from "../../shared/utils";
import { getBlockedSignupEmailMessage, isSignupEmailDomainBlocked } from "../../shared/signup-email-domain-policy";

import db from "../../config/db";
import { Request } from "express";
import { ERROR_KEY, SUCCESS_KEY } from "./passport-constants";
import { reevaluateDowngradeAfterInvitationAccepted } from "../../services/plan-downgrade-service";

async function isGoogleAccountFound(email: string) {
  const q = `
    SELECT 1
    FROM users
    WHERE LOWER(email) = $1
      AND google_id IS NOT NULL;
  `;
  const result = await db.query(q, [email.toLowerCase().trim()]);
  return !!result.rowCount;
}

async function isAccountDeactivated(email: string) {
  const q = `
    SELECT 1
    FROM users
    WHERE LOWER(email) = $1
      AND is_deleted = TRUE;
  `;
  const result = await db.query(q, [email.toLowerCase().trim()]);
  return !!result.rowCount;
}

async function registerUser(password: string, team_id: string, name: string, team_name: string, email: string, timezone: string, team_member_id: string, invitation_id: string | null) {
  const salt = bcrypt.genSaltSync(10);
  const encryptedPassword = bcrypt.hashSync(password, salt);

  const teamId = team_id || null;
  const q = "SELECT register_user($1) AS user;";

  const body = {
    name,
    team_name,
    email: email.toLowerCase().trim(),
    password: encryptedPassword,
    timezone,
    invited_team_id: teamId,
    team_member_id,
    invitation_id,
  };

  const result = await db.query(q, [JSON.stringify(withRegistrationContext(body))]);
  const [data] = result.rows;
  return data.user;
}

// Invitation signups are verified by the invitation itself; everyone else gets an email.
async function sendVerificationIfNeeded(userId: string, email: string, name: string) {
  try {
    const result = await db.query("SELECT email_verified_at FROM users WHERE id = $1;", [userId]);
    if (result.rows[0] && !result.rows[0].email_verified_at) await sendEmailVerification(userId, email, name);
  } catch (error) {
    log_error(error);
  }
}

async function handleSignUp(req: Request, email: string, password: string, done: any) {
  (req.session as any).flash = {};
  // team = Invited team_id if req.body.from_invitation is true
  const { name, team_name, team_member_id, team_id, timezone } = req.body;

  if (!team_name) return done(null, null, req.flash(ERROR_KEY, "Team name is required"));

  let invitationId: string | null = null;
  if (team_id || team_member_id) {
    try {
      const invitation = await db.query(
        `SELECT id FROM email_invitations
         WHERE team_id::text = $1 AND team_member_id::text = $2 AND LOWER(TRIM(email)) = LOWER(TRIM($3))
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [team_id || null, team_member_id || null, email],
      );
      invitationId = invitation.rows[0]?.id || null;
      if (!invitationId || !verifyRegistrationInvitationToken(req.body.invitation_token, team_id, team_member_id, email, invitationId)) {
        return done(null, null, req.flash(ERROR_KEY, "This invitation is invalid or expired. Please request a new invitation."));
      }
    } catch (error) {
      log_error(error);
      return done(null, null, req.flash(ERROR_KEY, DEFAULT_ERROR_MESSAGE));
    }
  }

  // Sanitize user name to prevent HTML injection attacks
  // This ensures malicious HTML/JavaScript cannot be stored in the database or rendered in emails
  const sanitizedName = sanitizePlainText(name || "");

  if (await isSignupEmailDomainBlocked(email))
    return done(null, null, req.flash(ERROR_KEY, getBlockedSignupEmailMessage(req.headers["accept-language"])));

  const googleAccountFound = await isGoogleAccountFound(email);
  if (googleAccountFound)
    return done(null, null, req.flash(ERROR_KEY, `${req.body.email} is already linked with a Google account.`));

  const accountDeactivated = await isAccountDeactivated(email);
  if (accountDeactivated)
    return done(null, null, req.flash(ERROR_KEY, `Account for email ${email} has been deactivated. Please contact support to reactivate your account.`));

  try {
    const user = await registerUser(password, team_id, sanitizedName, team_name, email, timezone, team_member_id, invitationId);
    // An invited signup consumes the invitation inside registerUser, so the seat count changes here.
    if (invitationId) await reevaluateDowngradeAfterInvitationAccepted(team_id);
    sendWelcomeEmail(email, sanitizedName);
    if (isEmailVerificationEnabled()) void sendVerificationIfNeeded(user.id, email, sanitizedName);
    // A new account starts at access epoch 0 (see serialize).
    return done(null, { ...user, access_epoch: 0 }, req.flash(SUCCESS_KEY, "Registration successful. Please check your email for verification."));
  } catch (error: any) {
    const message = (error?.message) || "";

    if (message === "ERROR_INVALID_JOINING_EMAIL") {
      return done(null, null, req.flash(ERROR_KEY, `No invitations found for email ${req.body.email}.`));
    }

    if (message.includes("ERROR_SIGNUP_EMAIL_DOMAIN_BLOCKED"))
      return done(null, null, req.flash(ERROR_KEY, getBlockedSignupEmailMessage(req.headers["accept-language"])));

    // if error.message is "email already exists" then it should have the email address in the error message after ":".
    if (message.includes("EMAIL_EXISTS_ERROR") || error.constraint === "users_google_id_uindex") {
      const [, value] = error.message.split(":");
      return done(null, null, req.flash(ERROR_KEY, `Worklenz account already exists for email ${value}.`));
    }


    if (message.includes("TEAM_NAME_EXISTS_ERROR")) {
      const [, value] = error.message.split(":");
      return done(null, null, req.flash(ERROR_KEY, `Team name "${value}" already exists. Please choose a different team name.`));
    }

    // The Team name is already taken.
    if (error.constraint === "teams_url_uindex" || error.constraint === "teams_name_uindex") {
      return done(null, null, req.flash(ERROR_KEY, `Team name "${team_name}" is already taken. Please choose a different team name.`));
    }

    log_error(error);
    return done(null, null, req.flash(ERROR_KEY, DEFAULT_ERROR_MESSAGE));
  }
}

export default new LocalStrategy({
  usernameField: "email",
  passwordField: "password",
  passReqToCallback: true
}, (req, email, password, done) => void handleSignUp(req, email, password, done));
