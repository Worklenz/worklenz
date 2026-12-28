import { PORTAL_LINK_SECONDS, openablePortalUrl } from "../../shared/private-portal-files";
import ClientPortalControllerBase from "./client-portal-base";
import { AuthenticatedClientRequest } from "../../middlewares/client-auth-middleware";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import db from "../../config/db";

/** A message's file, as a link that expires. Staff read the same messages through their own session. */
const messageFileUrl = (req: AuthenticatedClientRequest, url: string | null) =>
  openablePortalUrl(url, {
    teamId: req.organizationId as string,
    owners: [req.clientId],
    expiresInSeconds: (req as { user?: unknown }).user ? PORTAL_LINK_SECONDS.staff : PORTAL_LINK_SECONDS.client,
  });

export default class ClientPortalChatController extends ClientPortalControllerBase {

  static async getChats(
    req: AuthenticatedClientRequest,
    res: IWorkLenzResponse
  ) {
    try {
      const { clientId } = req;
      const { organizationId } = req;
      const { page = 1, limit = 20 } = req.query;

      // Get chat conversations grouped by date
      const query = `
        WITH chat_summary AS (
          SELECT
            DATE(created_at) as chat_date,
            COUNT(*) as message_count,
            MAX(created_at) as last_message_at,
            MAX(CASE WHEN sender_type = 'team_member' THEN created_at END) as last_team_message_at,
            COUNT(CASE WHEN read_at IS NULL AND sender_type = 'team_member' THEN 1 END) as unread_count
          FROM client_portal_chat_messages
          WHERE client_id = $1 AND organization_team_id = $2
          GROUP BY DATE(created_at)
        ),
        last_messages AS (
          SELECT DISTINCT ON (DATE(created_at))
            DATE(created_at) as chat_date,
            message as last_message_text
          FROM client_portal_chat_messages
          WHERE client_id = $1 AND organization_team_id = $2
          ORDER BY DATE(created_at), created_at DESC
        )
        SELECT
          cs.chat_date,
          cs.message_count,
          cs.last_message_at,
          cs.last_team_message_at,
          cs.unread_count,
          lm.last_message_text
        FROM chat_summary cs
        LEFT JOIN last_messages lm ON cs.chat_date = lm.chat_date
        ORDER BY cs.chat_date DESC
        LIMIT $3 OFFSET $4
      `;

      const offset = (Number(page) - 1) * Number(limit);
      const result = await db.query(query, [
        clientId,
        organizationId,
        Number(limit),
        offset,
      ]);

      // Get total count
      const countQuery = `
        SELECT COUNT(DISTINCT DATE(created_at)) as total
        FROM client_portal_chat_messages
        WHERE client_id = $1 AND organization_team_id = $2
      `;
      const countResult = await db.query(countQuery, [
        clientId,
        organizationId,
      ]);
      const total = parseInt(countResult.rows[0]?.total || "0");

      const chats = result.rows.map((row: any) => ({
        date: row.chat_date,
        messageCount: parseInt(row.message_count || "0"),
        lastMessageAt: row.last_message_at,
        lastTeamMessageAt: row.last_team_message_at,
        unreadCount: parseInt(row.unread_count || "0"),
        hasNewMessages: row.unread_count > 0,
        lastMessage: row.last_message_text || null,
      }));

      return res.json(
        new ServerResponse(
          true,
          {
            chats,
            total,
            page: Number(page),
            limit: Number(limit),
          },
          "Chats retrieved successfully"
        )
      );
    } catch (error) {
      console.error("Error fetching chats:", error);
      return res
        .status(500)
        .json(new ServerResponse(false, null, "Failed to retrieve chats"));
    }
  }

  static async getChatDetails(
    req: AuthenticatedClientRequest,
    res: IWorkLenzResponse
  ) {
    try {
      const { id } = req.params; // This would be the date in format YYYY-MM-DD
      const { clientId } = req;
      const { organizationId } = req;
      const { page = 1, limit = 50 } = req.query;

      // Get messages for a specific date
      const query = `
        SELECT
          m.id,
          m.sender_type,
          m.sender_id,
          m.message,
          m.message_type,
          m.file_url,
          m.read_at,
          m.created_at,
          CASE
            WHEN m.sender_type = 'team_member' THEN u.name
            WHEN m.sender_type = 'client' THEN cu.name
          END as sender_name,
          CASE
            WHEN m.sender_type = 'team_member' THEN u.avatar_url
            ELSE NULL
          END as sender_avatar
        FROM client_portal_chat_messages m
        LEFT JOIN users u ON m.sender_type = 'team_member' AND m.sender_id = u.id
        LEFT JOIN client_users cu ON m.sender_type = 'client' AND m.sender_id = cu.id
        WHERE m.client_id = $1
        AND m.organization_team_id = $2
        AND DATE(m.created_at) = $3
        ORDER BY m.created_at ASC
        LIMIT $4 OFFSET $5
      `;

      const offset = (Number(page) - 1) * Number(limit);
      const result = await db.query(query, [
        clientId,
        organizationId,
        id,
        Number(limit),
        offset,
      ]);

      // Get total count for the date
      const countQuery = `
        SELECT COUNT(*) as total
        FROM client_portal_chat_messages
        WHERE client_id = $1 AND organization_team_id = $2 AND DATE(created_at) = $3
      `;
      const countResult = await db.query(countQuery, [
        clientId,
        organizationId,
        id,
      ]);
      const total = parseInt(countResult.rows[0]?.total || "0");

      const messages = await Promise.all(result.rows.map(async (row: any) => ({
        id: row.id,
        senderType: row.sender_type,
        senderId: row.sender_id,
        senderName: row.sender_name,
        senderAvatar: row.sender_avatar,
        message: row.message,
        messageType: row.message_type,
        fileUrl: await messageFileUrl(req, row.file_url),
        readAt: row.read_at,
        createdAt: row.created_at,
        isFromClient: row.sender_type === "client",
      })));

      // Mark messages as read (for client user)
      await db.query(
        "UPDATE client_portal_chat_messages SET read_at = NOW() WHERE client_id = $1 AND organization_team_id = $2 AND DATE(created_at) = $3 AND sender_type = 'team_member' AND read_at IS NULL",
        [clientId, organizationId, id]
      );

      return res.json(
        new ServerResponse(
          true,
          {
            date: id,
            messages,
            total,
            page: Number(page),
            limit: Number(limit),
          },
          "Chat details retrieved successfully"
        )
      );
    } catch (error) {
      console.error("Error fetching chat details:", error);
      return res
        .status(500)
        .json(
          new ServerResponse(false, null, "Failed to retrieve chat details")
        );
    }
  }

  /**
   * Organization side: a client's whole conversation as one thread (not split per day), the
   * latest `limit` messages in chronological order. Opening it marks the client's messages as
   * read for the team.
   */
  static async getClientThread(
    req: AuthenticatedClientRequest,
    res: IWorkLenzResponse
  ) {
    try {
      const { clientId } = req;
      const { organizationId } = req;
      const { page = 1, limit = 100 } = req.query;
      const offset = (Number(page) - 1) * Number(limit);

      const query = `
        SELECT * FROM (
          SELECT
            m.id,
            m.sender_type,
            m.sender_id,
            m.message,
            m.message_type,
            m.file_url,
            m.read_at,
            m.created_at,
            CASE
              WHEN m.sender_type = 'team_member' THEN u.name
              WHEN m.sender_type = 'client' THEN cu.name
            END as sender_name,
            CASE
              WHEN m.sender_type = 'team_member' THEN u.avatar_url
              ELSE NULL
            END as sender_avatar
          FROM client_portal_chat_messages m
          LEFT JOIN users u ON m.sender_type = 'team_member' AND m.sender_id = u.id
          LEFT JOIN client_users cu ON m.sender_type = 'client' AND m.sender_id = cu.id
          WHERE m.client_id = $1
            AND m.organization_team_id = $2
          ORDER BY m.created_at DESC
          LIMIT $3 OFFSET $4
        ) latest
        ORDER BY latest.created_at ASC
      `;
      const result = await db.query(query, [
        clientId,
        organizationId,
        Number(limit),
        offset,
      ]);

      const countResult = await db.query(
        "SELECT COUNT(*) as total FROM client_portal_chat_messages WHERE client_id = $1 AND organization_team_id = $2",
        [clientId, organizationId]
      );
      const total = parseInt(countResult.rows[0]?.total || "0");

      const messages = await Promise.all(result.rows.map(async (row: any) => ({
        id: row.id,
        senderType: row.sender_type,
        senderId: row.sender_id,
        senderName: row.sender_name,
        senderAvatar: row.sender_avatar,
        message: row.message,
        messageType: row.message_type,
        fileUrl: await messageFileUrl(req, row.file_url),
        readAt: row.read_at,
        createdAt: row.created_at,
        isFromClient: row.sender_type === "client",
      })));

      await db.query(
        "UPDATE client_portal_chat_messages SET read_at = NOW() WHERE client_id = $1 AND organization_team_id = $2 AND sender_type = 'client' AND read_at IS NULL",
        [clientId, organizationId]
      );

      return res.json(
        new ServerResponse(
          true,
          { messages, total, page: Number(page), limit: Number(limit) },
          "Chat retrieved successfully"
        )
      );
    } catch (error) {
      console.error("Error fetching client chat thread:", error);
      return res
        .status(500)
        .json(new ServerResponse(false, null, "Failed to retrieve chat"));
    }
  }

  static async getMessages(
    req: AuthenticatedClientRequest,
    res: IWorkLenzResponse
  ) {
    try {
      const { clientId } = req;
      const { organizationId } = req;
      const { page = 1, limit = 50, since } = req.query;

      // Get recent messages
      let query = `
        SELECT 
          m.id,
          m.sender_type,
          m.sender_id,
          m.message,
          m.message_type,
          m.file_url,
          m.read_at,
          m.created_at,
          CASE
            WHEN m.sender_type = 'team_member' THEN u.name
            WHEN m.sender_type = 'client' THEN cu.name
          END as sender_name,
          CASE 
            WHEN m.sender_type = 'team_member' THEN u.avatar_url
            ELSE NULL
          END as sender_avatar
        FROM client_portal_chat_messages m
        LEFT JOIN users u ON m.sender_type = 'team_member' AND m.sender_id = u.id
        LEFT JOIN client_users cu ON m.sender_type = 'client' AND m.sender_id = cu.id
        WHERE m.client_id = $1 AND m.organization_team_id = $2
      `;

      const queryParams = [clientId, organizationId];
      let paramIndex = 3;

      // Add since filter if provided (for real-time updates)
      if (since) {
        query += ` AND m.created_at > $${paramIndex}`;
        queryParams.push(String(since));
        paramIndex++;
      }

      query += ` ORDER BY m.created_at DESC LIMIT $${paramIndex} OFFSET $${
        paramIndex + 1
      }`;
      const offset = (Number(page) - 1) * Number(limit);
      queryParams.push(String(Number(limit)), String(offset));

      const result = await db.query(query, queryParams);

      // Get total count
      let countQuery = `
        SELECT COUNT(*) as total
        FROM client_portal_chat_messages
        WHERE client_id = $1 AND organization_team_id = $2
      `;
      const countParams = [clientId, organizationId];
      if (since) {
        countQuery += ` AND created_at > $3`;
        countParams.push(String(since));
      }
      const countResult = await db.query(countQuery, countParams);
      const total = parseInt(countResult.rows[0]?.total || "0");

      const messages = await Promise.all(result.rows.map(async (row: any) => ({
        id: row.id,
        senderType: row.sender_type,
        senderId: row.sender_id,
        senderName: row.sender_name,
        senderAvatar: row.sender_avatar,
        message: row.message,
        messageType: row.message_type,
        fileUrl: await messageFileUrl(req, row.file_url),
        readAt: row.read_at,
        createdAt: row.created_at,
        isFromClient: row.sender_type === "client",
      })));

      return res.json(
        new ServerResponse(
          true,
          {
            messages: messages.reverse(), // Reverse to show oldest first
            total,
            page: Number(page),
            limit: Number(limit),
          },
          "Messages retrieved successfully"
        )
      );
    } catch (error) {
      console.error("Error fetching messages:", error);
      return res
        .status(500)
        .json(new ServerResponse(false, null, "Failed to retrieve messages"));
    }
  }

}
