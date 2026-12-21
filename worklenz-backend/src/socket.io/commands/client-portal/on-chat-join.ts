import { Server, Socket } from "socket.io";
import db from "../../../config/db";
import { loadClientSubject } from "../../../services/client-portal-v2/subject";
import { getLoggedInUserIdFromSocket, log } from "../../util";

export async function on_chat_join(io: Server, socket: Socket, data: any) {
  try {
    const { chatId } = data;
    
    if (!chatId) {
      socket.emit('error', { message: 'Chat ID is required' });
      return;
    }

    // The portal identity this join is authorized by. A portal rejection can run while the access
    // check awaits the database; it clears socket.user first, so compare again before joining.
    const portalUserAtCheck = (socket as any).user;
    if (typeof chatId !== "string" || !(await canAccessChat(socket, chatId))) {
      socket.emit('chat:joined', { success: false, error: 'Not allowed to join this chat' });
      return;
    }
    if (portalUserAtCheck?.type === "client" && (socket as any).user !== portalUserAtCheck) {
      socket.emit('chat:joined', { success: false, error: 'Not allowed to join this chat' });
      return;
    }

    // Join the chat room (synchronously after the check above, so nothing can run in between)
    socket.join(`chat_${chatId}`);
    
    // Log the join
    const userId = (socket as any).user?.id;
    const userName = (socket as any).user?.name || 'Unknown User';
    
    log("CLIENT_PORTAL", `User ${userName} (${userId}) joined chat ${chatId}`);
    
    // Notify others in the room (optional)
    socket.to(`chat_${chatId}`).emit('chat:user_joined', {
      userId: userId,
      userName: userName,
      chatId: chatId
    });

    // Confirm join to the user
    socket.emit('chat:joined', {
      success: true,
      chatId: chatId,
      message: `Joined chat ${chatId}`
    });

  } catch (error) {
    console.error('Error joining chat:', error);
    socket.emit('chat:joined', {
      success: false,
      error: 'Failed to join chat'
    });
  }
}

/** The client a chat room (`chat_<chatId>`) belongs to, or undefined when it is not a client chat. */
export function getChatRoomClientId(room: string): string | undefined {
  if (!room.startsWith("chat_")) return undefined;
  return CHAT_CLIENT_ID.exec(room.slice("chat_".length))?.[1]?.toLowerCase();
}

const CHAT_CLIENT_ID = /^(?:client_)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-\d{4}-\d{2}-\d{2})?$/i;

/**
 * A chat belongs to one client (`client_<id>` or `<id>-<date>`). Only that client's portal user, or an
 * active non-guest member of the team that owns the client, may join it.
 */
async function canAccessChat(socket: Socket, chatId: string): Promise<boolean> {
  const clientId = CHAT_CLIENT_ID.exec(chatId)?.[1];
  if (!clientId) return false;

  const portalUser = (socket as any).user as
    | { type?: string; clientId?: string; teamId?: string; clientUserId?: string }
    | undefined;
  if (portalUser?.type === "client") {
    if (portalUser.clientId !== clientId || !portalUser.teamId || !portalUser.clientUserId) return false;
    // socket.user is set once, when the portal room is joined. Check the contact again so a revoked
    // contact cannot join (and then receive) this client's chat.
    const subject = await loadClientSubject(db, {
      clientUserId: portalUser.clientUserId,
      clientId,
      teamId: portalUser.teamId,
      requirePortalAccess: true,
    });
    return !!subject?.contactId;
  }

  const userId = getLoggedInUserIdFromSocket(socket);
  if (!userId) return false;
  const result = await db.query(
    `SELECT 1
       FROM clients c
       JOIN team_members tm ON tm.team_id = c.team_id
      WHERE c.id = $1 AND tm.user_id = $2 AND tm.active IS TRUE AND tm.is_guest IS FALSE
      LIMIT 1`,
    [clientId, userId]
  );
  return !!result.rowCount;
}
