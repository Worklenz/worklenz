import db from "../config/db";
import { log_error } from "./utils";
import { disconnectUserSockets, USER_SESSIONS_REVOKED_CHANNEL } from "../pg_notify_listeners/db-user-sessions-revoked";

/** Closes the user's open sockets on every server instance. Call it after deleting their sessions. */
export async function disconnectUserEverywhere(userId: string): Promise<void> {
  disconnectUserSockets(userId);
  // Other server instances hold their own sockets.
  await db.query("SELECT pg_notify($1, $2);", [USER_SESSIONS_REVOKED_CHANNEL, userId]);
}

/**
 * Links a Google or Apple id to an existing account.
 *
 * Linking to an account whose address was never verified makes a database trigger end all access the
 * previous password holder had: password, sessions, connected apps and, by notifying every server
 * instance in the same transaction, open sockets (users_email_verification_guard).
 */
export async function linkOAuthProvider(userId: string, column: "google_id" | "apple_id", providerId: string): Promise<void> {
  await db.query(`UPDATE users SET ${column} = $1 WHERE id = $2;`, [providerId, userId]);
}

export const LINK_REFUSED_MESSAGE = "We could not sign you in. Please try again.";

/**
 * Links a Google id while signing in. A failure is only logged for most accounts, which may still
 * sign in unlinked. It is "refused" when linking had to end someone else's access to the account:
 * letting the owner in would leave that access in place without anyone noticing.
 */
export async function linkGoogleAtSignIn(userId: string, googleId: string): Promise<"linked" | "skipped" | "refused"> {
  try {
    await linkOAuthProvider(userId, "google_id", googleId);
    return "linked";
  } catch (error) {
    log_error(error);
  }
  try {
    const result = await db.query(
      "SELECT (email_verification_required AND email_verified_at IS NULL) AS needs_reset FROM users WHERE id = $1;",
      [userId],
    );
    return result.rows[0]?.needs_reset === false ? "skipped" : "refused";
  } catch (error) {
    log_error(error);
    return "refused";
  }
}
