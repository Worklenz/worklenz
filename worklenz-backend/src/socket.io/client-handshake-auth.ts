import type { Socket } from "socket.io";
import db from "../config/db";
import { loadClientSubject } from "../services/client-portal-v2/subject";
import { SessionTokenClaims, isTokenSessionLive } from "../services/client-portal-v2/sessions.service";
import TokenService from "../services/token-service";
import { clientPortalLoginRoomName, clientPortalSessionRoomName } from "./client-portal-room";

export interface ClientHandshakeIdentity extends SessionTokenClaims {
  clientUserId: string;
}

/**
 * Verifies a Client Portal token (rejects on infrastructure errors) presented in the Socket.IO handshake.
 * Returns the verified identity claims so the connection handler can bind login/session rooms.
 */
export async function verifyClientHandshakeToken(token: unknown): Promise<ClientHandshakeIdentity | null> {
  if (typeof token !== "string" || !token) return null;

  let payload: ReturnType<typeof TokenService.verifyClientToken>;
  try {
    payload = TokenService.verifyClientToken(token);
  } catch {
    return null; // malformed or expired token
  }
  if (!payload?.clientId || !payload.organizationId || !payload.clientUserId) return null;

  // Database failures are not credential failures: they propagate so the caller can log them.
  // (TokenService.hasOrganizationAccess swallows them and returns false, so query directly.)
  const access = await db.query(
    "SELECT 1 FROM client_user_organizations WHERE client_user_id = $1 AND team_id = $2 LIMIT 1",
    [payload.clientUserId, payload.organizationId]
  );
  if (!access.rows.length) return null;
  const subject = await loadClientSubject(db, {
    clientUserId: payload.clientUserId,
    clientId: payload.clientId,
    teamId: payload.organizationId,
    requirePortalAccess: true,
  });
  if (!subject?.contactId) return null;
  if (!(await isTokenSessionLive(db, payload))) return null;
  return {
    clientUserId: payload.clientUserId,
    clientId: payload.clientId,
    organizationId: payload.organizationId,
    sessionId: payload.sessionId,
    authMethod: payload.authMethod,
    iat: payload.iat,
  };
}

/**
 * Verifies a Client Portal token (rejects on infrastructure errors) presented in the Socket.IO handshake. Applies the same checks the
 * HTTP client middleware and the client-portal room join make: a valid signature, an identified
 * contact, current organization access and an active subject.
 */
export async function isValidClientHandshakeToken(token: unknown): Promise<boolean> {
  return (await verifyClientHandshakeToken(token)) !== null;
}

/**
 * Joins login and session rooms for an authenticated client socket, then re-checks the session so
 * a revocation landing during connect/join disconnects the socket immediately.
 */
export async function bindClientSocketRooms(
  socket: Socket,
  identity: ClientHandshakeIdentity
): Promise<boolean> {
  const loginRoom = clientPortalLoginRoomName(identity.clientUserId);
  const sessionRoom = identity.sessionId ? clientPortalSessionRoomName(identity.sessionId) : null;
  await socket.join(loginRoom);
  if (sessionRoom) await socket.join(sessionRoom);

  if (!(await isTokenSessionLive(db, identity))) {
    if (sessionRoom) await socket.leave(sessionRoom);
    await socket.leave(loginRoom);
    socket.disconnect(true);
    return false;
  }
  return true;
}
