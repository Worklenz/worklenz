import { z } from "zod";
import { htmlToPlainText } from "../../shared/utils";
import { truncateText } from "./helpers";
import { defineTool } from "./types";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;
/** The notifications endpoint never returns more rows than this. */
const API_ROW_CAP = 100;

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
  description:
    "Returns your recent unread or read notifications (up to 50) in the connected workspace only. " +
    "`total` is the full number in this workspace; it can be lower than the badge in the Worklenz app, " +
    "which also counts other workspaces and pending invitations.",
  inputSchema: {
    filter: z.enum(["unread", "read"]).optional().describe("Show 'unread' (default) or 'read' notifications."),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe("Maximum notifications to return (default 25, max 50)."),
  },
  run: async ({ api }, args) => {
    const limit = args.limit ?? DEFAULT_LIMIT;
    const filter = args.filter === "read" ? "Read" : "Unread";

    const [rows, unreadCount] = await Promise.all([
      api.get<INotificationRow[]>("/api/v1/notifications", { filter }),
      filter === "Unread" ? api.get<number>("/api/v1/notifications/unread-count") : Promise.resolve(null),
    ]);
    const all = Array.isArray(rows) ? rows : [];
    const list = all.slice(0, limit);
    const total = typeof unreadCount === "number" ? unreadCount : all.length;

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
        returned: list.length,
        total,
        // Read notifications have no count endpoint, so a full page means "at least this many".
        total_is_minimum: unreadCount === null && all.length >= API_ROW_CAP,
        scope: "current_workspace",
      },
      targetIds: list.map((n) => n.id),
    };
  },
});
