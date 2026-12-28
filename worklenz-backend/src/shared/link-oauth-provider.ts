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
 * Linking to an account whose address was never verified makes a database trigger clear the password
 * and delete its sessions, because whoever set that password may not own the address. Open sockets
 * were authenticated when they connected and would survive that, so they are closed here too.
 */
export async function linkOAuthProvider(userId: string, column: "google_id" | "apple_id", providerId: string): Promise<void> {
  const before = await db.query("SELECT password IS NOT NULL AS has_password FROM users WHERE id = $1;", [userId]);
  await db.query(`UPDATE users SET ${column} = $1 WHERE id = $2;`, [providerId, userId]);
  if (!before.rows[0]?.has_password) return;

  try {
    const after = await db.query("SELECT password IS NOT NULL AS has_password FROM users WHERE id = $1;", [userId]);
    if (after.rows[0]?.has_password) return;
  } catch (error) {
    // The password may already be gone and no later sign-in comes through here, so disconnect.
    // A user whose password was kept just reconnects.
    log_error(error);
  }

  await disconnectUserEverywhere(userId);
}
