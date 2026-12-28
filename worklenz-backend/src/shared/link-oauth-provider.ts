import db from "../config/db";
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
