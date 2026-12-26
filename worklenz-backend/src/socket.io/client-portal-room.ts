import type { Server } from "socket.io";
import { legacySessionId } from "../services/client-portal-v2/legacy-session-id";

/** Team-scoped room: Owners/Admins viewing the Admin Client Portal. */
export const clientPortalTeamRoomName = (teamId: string) => `client_portal_team:${teamId}`;

/** Client-scoped room: authenticated client users for one client org in a team. */
export const clientPortalClientRoomName = (teamId: string, clientId: string) =>
  `client_portal_client:${teamId}:${clientId}`;

/**
 * One contact inside a client org. Identifier-bearing portal events go here, never to the shared
 * client room, so a contact who cannot see a private approval or request does not learn its ids.
 */
export const clientPortalContactRoomName = (teamId: string, clientId: string, contactId: string) =>
  `client_portal_contact:${teamId}:${clientId}:${contactId}`;

/** One signed-in device session. Lets revocation disconnect only that device's sockets. */
export const clientPortalSessionRoomName = (sessionId: string) => `client_portal_session:${sessionId}`;

/**
 * One client login's sockets whose token carries no session id (issued before sessions existed). Sockets with
 * a session are ended through its room, so "sign out all devices" cannot hit one that signed in afterwards.
 */
export const clientPortalLoginRoomName = (clientUserId: string) => `client_portal_login:${clientUserId}`;

/**
 * Rooms a client socket sits in so it can be disconnected. A token from before sessions existed has two: the
 * login's, for "sign out all devices", and that of the session it becomes, for ending just this device.
 */
export const clientPortalEndRoomNames = (claims: { clientUserId: string; sessionId?: string; iat?: number }): string[] =>
  claims.sessionId
    ? [clientPortalSessionRoomName(claims.sessionId)]
    : [clientPortalLoginRoomName(claims.clientUserId), clientPortalSessionRoomName(legacySessionId(claims))];

/** Disconnects live sockets bound to the given ended session ids. No-op when Socket.IO is unavailable. */
export function disconnectClientSessionSockets(
  io: Server | null | undefined,
  sessionIds: string | string[]
): void {
  if (!io) return;
  const ids = Array.isArray(sessionIds) ? sessionIds : [sessionIds];
  for (const sessionId of ids) {
    if (sessionId) io.in(clientPortalSessionRoomName(sessionId)).disconnectSockets(true);
  }
}

/** Disconnects a client login's sockets that have no session. End the others by session id. */
export function disconnectClientLoginSockets(
  io: Server | null | undefined,
  clientUserId: string | undefined
): void {
  if (!io || !clientUserId) return;
  io.in(clientPortalLoginRoomName(clientUserId)).disconnectSockets(true);
}

/** String socket events (not numeric enum) so admin + client apps stay in sync without enum drift. */
export const CLIENT_PORTAL_SOCKET = {
  JOIN_ROOM: "client_portal:join_room",
  DATA_UPDATED: "client_portal:data_updated",
} as const;

export type ClientPortalDataUpdatedPayload = {
  teamId: string;
  clientId?: string | null;
  projectId?: string | null;
  /** Matches client notification type or staff kind slug (approval, change_request, …). */
  type: string;
  referenceId?: string | null;
  source: "staff" | "client";
};

/** Rooms that may receive a Client Portal event for one client: the team's Owners/Admins and that client. */
export function emitToClientPortalRooms(io: Server, teamId: string | undefined, clientId: string | undefined, event: string, payload: unknown, extraRooms: string[] = []) {
  if (!teamId || !clientId) return; // never fall back to a broadcast
  // Chained rooms are de-duplicated by Socket.IO, so a socket in several of them gets one copy.
  let target = io.to(clientPortalTeamRoomName(teamId)).to(clientPortalClientRoomName(teamId, clientId));
  for (const room of extraRooms) target = target.to(room);
  target.emit(event, payload);
}
