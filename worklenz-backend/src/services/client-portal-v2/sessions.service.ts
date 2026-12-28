import { withTransaction } from "../client-contacts-service";
import { PortalError, notFound } from "./errors";
import { legacySessionId } from "./legacy-session-id";
import { Queryable } from "./types";

/**
 * Signed-in devices. A client token names a session row, and the row decides whether the token still
 * works, so signing out, "sign out all devices" and revoking access end a session at once.
 *
 *   otp   signed in with an emailed code; belongs to the login and can switch between its workspaces
 *   link  signed in by tapping a link a team member shared; tied to one contact of one client
 *
 * A session lasts 30 days from its last use.
 */

export type ClientAuthMethod = "otp" | "link";

export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

export const sessionExpiresAt = (): string => new Date(Date.now() + SESSION_MS).toISOString();

export interface ActiveSession {
  id: string;
  authMethod: ClientAuthMethod;
}

export interface SessionTokenClaims {
  sessionId?: string;
  authMethod?: ClientAuthMethod;
  clientUserId?: string;
  clientId: string;
  organizationId: string;
  iat?: number;
}

export async function startSession(
  q: Queryable,
  input: {
    clientUserId: string;
    userAgent?: string | null;
    link?: { id: string; teamId: string; clientId: string; contactId: string };
  }
): Promise<ActiveSession> {
  const authMethod: ClientAuthMethod = input.link ? "link" : "otp";
  const result = await q.query(
    `INSERT INTO client_user_sessions
       (client_user_id, auth_method, team_id, client_id, contact_id, magic_link_id, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() + INTERVAL '${SESSION_DAYS} days')
     RETURNING id`,
    [
      input.clientUserId,
      authMethod,
      input.link?.teamId ?? null,
      input.link?.clientId ?? null,
      input.link?.contactId ?? null,
      input.link?.id ?? null,
      input.userAgent?.slice(0, 500) ?? null,
    ]
  );
  return { id: result.rows[0].id, authMethod };
}

/**
 * The live session behind a token, or null when it was ended or has lapsed. The sign-in method comes
 * from the row, never from the token. Reading it counts as use, recorded at most once an hour.
 */
export async function findActiveSession(q: Queryable, claims: SessionTokenClaims): Promise<ActiveSession | null> {
  if (!claims.sessionId || !claims.clientUserId) return null;
  const result = await q.query(
    `SELECT id, auth_method, team_id, client_id, (last_used_at < NOW() - INTERVAL '1 hour') AS stale
       FROM client_user_sessions
      WHERE id = $1 AND client_user_id = $2 AND revoked_at IS NULL AND expires_at > NOW()`,
    [claims.sessionId, claims.clientUserId]
  );
  const row = result.rows[0];
  if (!row) return null;
  // A link session is for one client only, whatever the token says.
  if (row.auth_method === "link" && (row.client_id !== claims.clientId || row.team_id !== claims.organizationId)) {
    return null;
  }
  if (row.stale) {
    await q.query(
      `UPDATE client_user_sessions
          SET last_used_at = NOW(), expires_at = NOW() + INTERVAL '${SESSION_DAYS} days'
        WHERE id = $1 AND revoked_at IS NULL`,
      [row.id]
    );
  }
  return { id: row.id, authMethod: row.auth_method };
}

/**
 * Refuses legacy tokens (no sessionId) issued at or before the user's last "sign out all devices", and those
 * whose own session (see `legacySessionId`) was ended.
 * JWT `iat` has whole-second precision, so compare against the floored second of `signed_out_all_at`.
 */
export async function isLegacyTokenLive(
  q: Queryable,
  claims: SessionTokenClaims,
  options: { lock?: boolean } = {}
): Promise<boolean> {
  if (!claims.clientUserId) return true;
  const result = await q.query(
    `SELECT EXISTS (SELECT 1 FROM client_user_sessions s WHERE s.id = $2 AND s.revoked_at IS NOT NULL) AS session_ended,
            signed_out_all_at FROM client_users WHERE id = $1${options.lock ? " FOR UPDATE" : ""}`,
    [claims.clientUserId, legacySessionId(claims)]
  );
  if (result.rows[0]?.session_ended) return false;
  const signedOutAllAt = result.rows[0]?.signed_out_all_at;
  if (!signedOutAllAt) return true;
  if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat)) return false;
  const parsed = signedOutAllAt instanceof Date ? signedOutAllAt : new Date(signedOutAllAt as string);
  if (Number.isNaN(parsed.getTime())) return false;
  return claims.iat > Math.floor(parsed.getTime() / 1000);
}

/**
 * Whether a token may still be used. Tokens issued before sessions existed carry no session id; they
 * expire within 24 hours on their own, become a session when refreshed, and end with it or on
 * "sign out all devices".
 */
export async function isTokenSessionLive(q: Queryable, claims: SessionTokenClaims): Promise<boolean> {
  if (!claims.sessionId) {
    if (claims.authMethod === "link") return false;
    return isLegacyTokenLive(q, claims);
  }
  return (await findActiveSession(q, claims)) !== null;
}

export const sessionEnded = (): PortalError =>
  new PortalError(401, "You have been signed out. Please sign in again.", "SESSION_ENDED");

/**
 * Gives a token from before sessions existed its session row, or refuses it when the person has signed
 * out everywhere. The login row stays locked from the check to the insert, and `endAllSessions` takes the
 * same lock first, so a sign-out cannot slip in between and leave a new session behind.
 *
 * A token whose session was ended does not get a new one.
 */
export async function upgradeLegacySession(
  claims: SessionTokenClaims & { clientUserId: string },
  userAgent?: string | null
): Promise<ActiveSession> {
  return withTransaction(async tx => {
    if (!(await isLegacyTokenLive(tx, claims, { lock: true }))) throw sessionEnded();
    const result = await tx.query(
      `INSERT INTO client_user_sessions AS s (id, client_user_id, auth_method, user_agent, expires_at)
       VALUES ($1, $2, 'otp', $3, NOW() + INTERVAL '${SESSION_DAYS} days')
       ON CONFLICT (id) DO UPDATE SET last_used_at = NOW()
         WHERE s.revoked_at IS NULL AND s.expires_at > NOW()
       RETURNING s.id`,
      [
        legacySessionId(claims),
        claims.clientUserId,
        userAgent?.slice(0, 500) ?? null,
      ]
    );
    if (result.rows.length === 0) throw sessionEnded();
    return { id: result.rows[0].id, authMethod: "otp" };
  });
}

export interface ClientSessionDto {
  id: string;
  device: string;
  authMethod: ClientAuthMethod;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

const BROWSERS: Array<[RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone|iPod/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "Mac"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

/** "Chrome on Android". Empty when nothing is recognised, so the app can show its own wording. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(ua))?.[1];
  return browser && system ? `${browser} on ${system}` : browser ?? system ?? "";
}

/** The person's signed-in devices. A link session sees only itself. */
export async function listSessions(
  q: Queryable,
  input: { clientUserId: string; current: ActiveSession | null }
): Promise<ClientSessionDto[]> {
  const { current } = input;
  const result = await q.query(
    `SELECT id, auth_method, user_agent, created_at, last_used_at
       FROM client_user_sessions
      WHERE client_user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
        AND ($2::uuid IS NULL OR id = $2::uuid)
      ORDER BY (id = $3::uuid) DESC NULLS LAST, last_used_at DESC`,
    [input.clientUserId, current?.authMethod === "link" ? current.id : null, current?.id ?? null]
  );
  return result.rows.map(row => ({
    id: row.id,
    device: deviceLabel(row.user_agent),
    authMethod: row.auth_method,
    createdAt: new Date(row.created_at).toISOString(),
    lastUsedAt: new Date(row.last_used_at).toISOString(),
    current: row.id === current?.id,
  }));
}

export async function endSession(q: Queryable, clientUserId: string, sessionId: string): Promise<void> {
  const result = await q.query(
    `UPDATE client_user_sessions SET revoked_at = NOW()
      WHERE id = $1 AND client_user_id = $2 AND revoked_at IS NULL
      RETURNING id`,
    [sessionId, clientUserId]
  );
  if (result.rows.length === 0) throw notFound("Device");
}

/**
 * Call inside a transaction: the login row is written first, which makes `upgradeLegacySession` take turns.
 * Returns the ended session ids, so callers can disconnect their sockets after commit.
 */
export async function endAllSessions(tx: Queryable, clientUserId: string): Promise<string[]> {
  await tx.query(`UPDATE client_users SET signed_out_all_at = clock_timestamp() WHERE id = $1`, [clientUserId]);
  const result = await tx.query(
    `UPDATE client_user_sessions SET revoked_at = NOW() WHERE client_user_id = $1 AND revoked_at IS NULL RETURNING id`,
    [clientUserId]
  );
  return result.rows.map(row => row.id as string);
}

/**
 * Ends what shared links gave out, for one contact or a whole client: unused links stop working and
 * link sessions end. Call it in the transaction that takes access away, so restoring access later does
 * not bring an old link back. Returns ended session ids so callers can disconnect sockets after commit.
 */
export async function revokeLinkAccess(
  q: Queryable,
  scope: { contactId: string } | { clientId: string }
): Promise<string[]> {
  const [column, id] = "contactId" in scope ? ["contact_id", scope.contactId] : ["client_id", scope.clientId];
  await q.query(
    `UPDATE client_portal_magic_links SET revoked_at = NOW()
      WHERE ${column} = $1 AND consumed_at IS NULL AND revoked_at IS NULL`,
    [id]
  );
  const result = await q.query(
    `UPDATE client_user_sessions SET revoked_at = NOW()
      WHERE ${column} = $1 AND auth_method = 'link' AND revoked_at IS NULL
      RETURNING id`,
    [id]
  );
  return result.rows.map(row => row.id as string);
}

export const stepUpRequired = (): PortalError =>
  new PortalError(403, "Confirm it's you with an email code to do this.", "STEP_UP_REQUIRED");

/** Refuses what a shared link is not trusted with. */
export const assertEmailCodeSession = (authMethod: ClientAuthMethod | undefined): void => {
  if (authMethod === "link") throw stepUpRequired();
};
