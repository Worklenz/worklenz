import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { truncateText } from "./helpers";
import { defineTool } from "./types";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

interface IHomeTask {
  id: string;
  name: string;
  project_id: string;
  project_name?: string;
  status_name?: string;
  priority_name?: string;
  end_date?: string | null;
  done?: boolean;
}

interface IHomeTasksResponse {
  tasks?: IHomeTask[];
  total?: number;
  today?: number;
  upcoming?: number;
  overdue?: number;
  in_progress?: number;
}

export const getMyTasks = defineTool({
  name: "get_my_tasks",
  scope: "read",
  title: "Get my tasks",
  description:
    "Returns tasks assigned to you (or assigned by you) across all projects in your workspace. " +
    "Filter by tab ('all', 'today', 'overdue', 'upcoming', 'no_due_date', 'in_progress') or search text.",
  inputSchema: {
    tab: z
      .enum(["all", "today", "overdue", "upcoming", "no_due_date", "in_progress"])
      .optional()
      .describe("Filter tasks by due date or status tab (default: 'all')."),
    group_by: z
      .enum(["assigned_to_me", "assigned_by_me"])
      .optional()
      .describe("Whether to show tasks assigned to you or by you (default: 'assigned_to_me')."),
    search: z.string().max(100).optional().describe("Optional text to match in the task name."),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe("Maximum tasks to return (default 25, max 50)."),
    page: z.number().int().min(1).max(1000).optional().describe("Page number (default 1)."),
  },
  run: async ({ api }, args) => {
    const size = args.limit ?? DEFAULT_LIMIT;
    const index = args.page ?? 1;

    const result = await api.get<IHomeTasksResponse>("/api/v1/home/tasks", {
      current_tab: args.tab ?? "all",
      group_by: args.group_by ?? "assigned_to_me",
      search: args.search?.trim() || undefined,
      size,
      index,
    });

    const rows = Array.isArray(result?.tasks) ? result.tasks.slice(0, size) : [];
    const baseUrl = getBaseUrl();

    return {
      data: {
        tasks: rows.map((t) => ({
          id: t.id,
          name: truncateText(t.name, 200),
          project_id: t.project_id,
          project_name: t.project_name ?? null,
          status: t.status_name ?? null,
          priority: t.priority_name ?? null,
          due_date: t.end_date ?? null,
          done: Boolean(t.done),
          link: `${baseUrl}/worklenz/projects/${t.project_id}?task=${t.id}`,
        })),
        counts: {
          total: Number(result?.total ?? rows.length),
          today: Number(result?.today ?? 0),
          overdue: Number(result?.overdue ?? 0),
          upcoming: Number(result?.upcoming ?? 0),
          in_progress: Number(result?.in_progress ?? 0),
        },
        page: index,
      },
      targetIds: rows.map((t) => t.id),
    };
  },
});
