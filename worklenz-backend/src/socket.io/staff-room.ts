import { Socket } from "socket.io";

import db from "../config/db";
import { ISocketSession } from "../interfaces/socket-session";
import { isLoginRevoked } from "../shared/access-epoch";

async function isSessionLive(socket: Socket, userId: string): Promise<boolean> {
  const request = socket.request as ISocketSession & { sessionID?: string };
  if (await isLoginRevoked({ id: userId, access_epoch: request.session?.passport?.user?.access_epoch })) return false;
  const result = await db.query("SELECT 1 FROM pg_sessions WHERE sid = $1;", [request.sessionID ?? ""]);
  return result.rows.length > 0;
}

/**
 * Puts a staff socket in its user's room, then checks its session once more. A revocation handled
 * while the socket was still connecting found nothing in the room to close; one handled later does.
 */
export async function joinStaffRoom(socket: Socket, userId: string): Promise<boolean> {
  const room = `user:${userId}`;
  await socket.join(room);
  if (await isSessionLive(socket, userId)) return true;
  await socket.leave(room);
  socket.disconnect(true);
  return false;
}
