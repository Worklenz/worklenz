import db from "../config/db";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { getDeploymentMode } from "./deployment-mode";
import { sanitizePlainText } from "./utils";

/**
 * Makes sure the signed-in user has a workspace (organization, team, roles, owner membership and,
 * on cloud, the trial). Users created with lazy workspace signup have none until they finish
 * account setup. A user who already has one is left alone.
 *
 * The session on `req` is reloaded afterwards so the rest of the request sees the new team.
 * Returns the active team id, or null when the user could not be resolved.
 */
export async function ensureWorkspace(req: IWorkLenzRequest, organizationName?: string): Promise<string | null> {
  const userId = req.user?.id;
  if (!userId) return null;
  if (req.user?.team_id) return req.user.team_id;

  const name = sanitizePlainText(organizationName || "").trim() || sanitizePlainText(req.user?.name || "").trim() || "My workspace";

  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    // Serialises concurrent setup requests: the second one waits here, then sees the workspace the
    // first one committed and creates nothing.
    await client.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE;", [userId]);
    // Email/password accounts keep the TRIAL licence key; OAuth accounts never had one (the legacy
    // registration looked up a misspelled key).
    await client.query(
      `SELECT create_signup_workspace(
                u.id, $2, $2, $3,
                CASE WHEN u.password IS NOT NULL AND BTRIM(u.password) <> '' THEN 'TRIAL' END)
       FROM users u
       WHERE u.id = $1
         AND NOT EXISTS (SELECT 1 FROM teams WHERE user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM team_members WHERE user_id = u.id AND active IS TRUE);`,
      [userId, name, getDeploymentMode()],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const refreshed = await db.query("SELECT deserialize_user($1) AS user;", [userId]);
  const user = refreshed.rows[0]?.user;
  if (!user?.team_id) return null;

  req.user = user;
  return user.team_id as string;
}
