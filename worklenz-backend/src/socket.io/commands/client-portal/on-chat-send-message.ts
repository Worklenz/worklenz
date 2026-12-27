import { Server, Socket } from "socket.io";

/** The old client chat is read-only: clients can no longer open it. Messages go through Discussions. */
export function on_chat_send_message(_io: Server, socket: Socket, data?: { tempId?: string }) {
  socket.emit("chat:message_sent", {
    success: false,
    code: "CHAT_READ_ONLY",
    error: "Clients can no longer open this chat. Send the message from Discussions in the Client Portal.",
    tempId: data?.tempId,
  });
}
