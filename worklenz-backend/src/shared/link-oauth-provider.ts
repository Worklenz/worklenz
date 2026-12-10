import db from "../config/db";
import { IO } from "./io";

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

  const after = await db.query("SELECT password IS NOT NULL AS has_password FROM users WHERE id = $1;", [userId]);
  if (!after.rows[0]?.has_password) IO.getInstance()?.in(`user:${userId}`).disconnectSockets(true);
}
