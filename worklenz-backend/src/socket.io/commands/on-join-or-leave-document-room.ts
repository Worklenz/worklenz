import { Server, Socket } from "socket.io";
import db from "../../config/db";
import { ISocketSession } from "../../interfaces/socket-session";
import { IPassportSession } from "../../interfaces/passport-session";
import { logUnauthorizedSocketAccess, verifyProjectAccessSocket } from "../authorization";
import { log_error } from "../util";
import { canUseFeature } from "../../shared/entitlements/gates";
import { getProjectAccess } from "../../shared/project-access";
import { canUseTeamDocs } from "../../services/project-documents/document-scope";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const documentRoomName = (documentId: string) => `doc:${documentId}`;

/**
 * Joins or leaves a document-scoped Socket.IO room so active viewers receive
 * real-time notifications when another collaborator saves a newer version.
 */
export async function on_join_or_leave_document_room(
  _io: Server,
  socket: Socket,
  data: { id?: string | null; type?: string } | string
) {
  let parsed: { id?: string | null; type?: string } = {};
  try {
    const value = typeof data === "string" ? JSON.parse(data) : data;
    // Client input: "null", numbers and arrays parse fine but have no usable fields.
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    parsed = value;
  } catch {
    return;
  }

  const documentId = typeof parsed.id === "string" ? parsed.id.trim() : "";
  if (!UUID_REGEX.test(documentId)) return;

  const room = documentRoomName(documentId);

  if (parsed.type !== "join") {
    try {
      await socket.leave(room);
    } catch (error) {
      log_error(`Error leaving document room: ${error}`);
    }
    return;
  }

  try {
    const user = (socket.request as ISocketSession).session?.passport?.user as IPassportSession | undefined;
    const userId = user?.id;
    const teamId = user?.team_id;
    if (!userId || !teamId) {
      logUnauthorizedSocketAccess(socket, "JOIN_OR_LEAVE_DOCUMENT_ROOM", "document", documentId);
      return;
    }

    // Same gates as the HTTP routes: plan entitlement first.
    if (!canUseFeature(user, "project_docs")) {
      logUnauthorizedSocketAccess(socket, "JOIN_OR_LEAVE_DOCUMENT_ROOM", "document", documentId);
      return;
    }

    const result = await db.query(
      `SELECT d.id, d.team_id, d.project_id
       FROM project_documents d
       INNER JOIN team_members tm ON tm.team_id = d.team_id AND tm.user_id = $2 AND tm.active IS TRUE
       WHERE d.id = $1 AND d.deleted_at IS NULL
       LIMIT 1`,
      [documentId, userId]
    );
    const doc = result.rows[0] as { id: string; team_id: string; project_id: string | null } | undefined;
    if (!doc || doc.team_id !== teamId) {
      logUnauthorizedSocketAccess(socket, "JOIN_OR_LEAVE_DOCUMENT_ROOM", "document", documentId);
      return;
    }

    if (doc.project_id) {
      const hasProjectAccess = await verifyProjectAccessSocket(socket, doc.project_id);
      // Project docs also need the project's `docs` permission, as on the HTTP routes.
      const access = hasProjectAccess ? await getProjectAccess(user, doc.project_id) : null;
      if (!access?.permissions.docs) {
        logUnauthorizedSocketAccess(socket, "JOIN_OR_LEAVE_DOCUMENT_ROOM", "document", documentId);
        return;
      }
    } else if (!canUseTeamDocs(user)) {
      // Team docs are denied to guests, including guest team leads.
      logUnauthorizedSocketAccess(socket, "JOIN_OR_LEAVE_DOCUMENT_ROOM", "document", documentId);
      return;
    }

    await socket.join(room);
  } catch (error) {
    log_error(`Error joining document room: ${error}`);
  }
}
