import db from "../config/db";

/** What a session stores about its user (see passport/serialize). */
export interface ISessionUser {
  id: string | null;
  access_epoch?: number;
}

/**
 * True when the account's access was revoked after this session's password was checked. Revoking
 * deletes the sessions that exist at that moment; this catches one a login in progress saves later.
 */
export async function isLoginRevoked(user: ISessionUser): Promise<boolean> {
  if (typeof user.access_epoch !== "number") return false;
  const result = await db.query("SELECT access_epoch FROM users WHERE id = $1;", [user.id]);
  return result.rows[0]?.access_epoch !== user.access_epoch;
}
