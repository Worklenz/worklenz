import { z } from "zod";
import { htmlToPlainText } from "../../shared/utils";
import { truncateText } from "./helpers";
import { defineTool } from "./types";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

interface INotificationRow {
  id: string;
  message?: string | null;
  project?: string | null;
  project_id?: string | null;
  task_id?: string | null;
  team?: string | null;
  read?: boolean;
  created_at?: string;
}

const stripHtml = (input: string | null | undefined): string | null => {
  if (!input) return null;
  return htmlToPlainText(input) || null;
};

export const getMyNotifications = defineTool({
  name: "get_my_notifications",
  scope: "read",
  title: "Get my notifications",
  description: "Returns your recent unread or read notifications in Worklenz (up to 50).",
  inputSchema: {
    filter: z.enum(["unread", "read"]).optional().describe("Show 'unread' (default) or 'read' notifications."),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe("Maximum notifications to return (default 25, max 50)."),
  },
  run: async ({ api }, args) => {
    const limit = args.limit ?? DEFAULT_LIMIT;
    const filter = args.filter === "read" ? "Read" : "Unread";

    const rows = await api.get<INotificationRow[]>("/api/v1/notifications", { filter });
    const list = Array.isArray(rows) ? rows.slice(0, limit) : [];

    return {
      data: {
        filter: args.filter ?? "unread",
        notifications: list.map((n) => ({
          id: n.id,
          message: truncateText(stripHtml(n.message), 250),
          project: n.project ?? null,
          project_id: n.project_id ?? null,
          task_id: n.task_id ?? null,
          read: Boolean(n.read),
          created_at: n.created_at ?? null,
        })),
        total: Array.isArray(rows) ? rows.length : 0,
      },
      targetIds: list.map((n) => n.id),
    };
  },
});
