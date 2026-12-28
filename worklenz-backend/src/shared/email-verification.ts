import { createHmac, timingSafeEqual } from "crypto";
import db from "../config/db";
import { sendEmailEnhanced } from "./email";
import { getJwtSecret } from "./jwt-secret";
import { log_error, sanitizePlainText } from "./utils";

/** How long a verification link stays valid. */
export const EMAIL_VERIFICATION_TTL_MS = 48 * 60 * 60 * 1000;

/**
 * Email verification is off by default so installs without outbound email are unaffected.
 * Set EMAIL_VERIFICATION_ENABLED=true to send verification emails at signup.
 */
export function isEmailVerificationEnabled(): boolean {
  return process.env.EMAIL_VERIFICATION_ENABLED?.trim().toLowerCase() === "true";
}

/**
 * Accounts created before this cutoff keep their password when Google/Apple is linked (see the
 * users_email_verification_guard trigger). While verification is off the cutoff is 'infinity', so
 * every account is exempt; the first start with it on moves the cutoff to now.
 */
export async function syncEmailVerificationCutoff(): Promise<void> {
  try {
    await db.query(
      isEmailVerificationEnabled()
        ? "UPDATE email_verification_settings SET grandfather_before = CURRENT_TIMESTAMP WHERE grandfather_before = 'infinity';"
        : "UPDATE email_verification_settings SET grandfather_before = 'infinity' WHERE grandfather_before <> 'infinity';",
    );
  } catch (error) {
    log_error(error);
  }
}

function sign(payload: string): string {
  return createHmac("sha256", getJwtSecret()).update(`email-verification.${payload}`).digest("base64url");
}

/**
 * Stateless signed token: base64url(JSON [userId, email, expiresAtMs]).signature.
 * Bound to the address, so changing the email invalidates links sent for the old one.
 */
export function createEmailVerificationToken(userId: string, email: string, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify([userId, email.trim().toLowerCase(), now + EMAIL_VERIFICATION_TTL_MS]),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export interface IEmailVerificationClaim {
  userId: string;
  email: string;
}

export function readEmailVerificationToken(token: unknown, now = Date.now()): IEmailVerificationClaim | null {
  if (typeof token !== "string") return null;
  const [payload, signature, ...rest] = token.trim().split(".");
  if (!payload || !signature || rest.length) return null;

  const supplied = Buffer.from(signature);
  const expected = Buffer.from(sign(payload));
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;

  try {
    const [userId, email, expiresAt] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof userId !== "string" || typeof email !== "string" || typeof expiresAt !== "number") return null;
    if (expiresAt < now) return null;
    return { userId, email };
  } catch {
    return null;
  }
}

export function getFrontendBaseUrl(): string {
  const raw = process.env.FRONTEND_URL || "worklenz.com";
  return (raw.startsWith("http") ? raw : `https://${raw}`).replace(/\/+$/, "");
}

/** Absolute link the recipient clicks; handled by GET /secure/verify-email. */
export function buildEmailVerificationUrl(token: string): string {
  return `${getFrontendBaseUrl()}/secure/verify-email?token=${encodeURIComponent(token)}`;
}

/** Marks the address verified when the token is valid and still matches the account's email. */
export async function confirmEmailVerification(token: unknown): Promise<boolean> {
  const claim = readEmailVerificationToken(token);
  if (!claim) return false;

  const result = await db.query(
    `UPDATE users
     SET email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP)
     WHERE id = $1
       AND LOWER(TRIM(email)) = $2
       AND is_deleted IS NOT TRUE
     RETURNING id;`,
    [claim.userId, claim.email],
  );
  return Boolean(result.rowCount);
}

/** Sends the verification email. Never throws: a mail failure must not break signup. */
export async function sendEmailVerification(userId: string, email: string, name: string): Promise<boolean> {
  try {
    const url = buildEmailVerificationUrl(createEmailVerificationToken(userId, email));
    const safeName = sanitizePlainText(name || "");
    const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#1f1f1f">
        <h2 style="margin:0 0 16px">Confirm your email address</h2>
        <p>Hi ${safeName},</p>
        <p>Please confirm this email address so your teammates and workspace invitations can find you.</p>
        <p style="margin:24px 0">
          <a href="${url}" style="background:#1890ff;color:#ffffff;padding:10px 20px;border-radius:6px;text-decoration:none">Confirm email</a>
        </p>
        <p style="font-size:12px;color:#595959">This link expires in 48 hours. If you did not create a Worklenz account, you can ignore this email.</p>
      </div>`;
    const result = await sendEmailEnhanced({
      to: [email],
      subject: "Confirm your Worklenz email address",
      html,
      // The link alone confirms the address, so it must not be readable from email_logs.
      logHtml: html.split(url).join("[verification link removed]"),
    });
    return result.success;
  } catch {
    return false;
  }
}
