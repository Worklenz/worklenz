import { z } from "zod";
import { assertIsoDate, assertUuid, truncateText } from "./helpers";
import { defineTool, ToolInputError } from "./types";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

interface ITaskTimeLogRow {
  id: string;
  user_name?: string;
  time_spent?: number; // seconds
  description?: string | null;
  created_at?: string;
}

interface ITaskTimeLogsResponse {
  logs?: ITaskTimeLogRow[];
}

interface IFeedTimeLogRow {
  id: string;
  task_id?: string;
  task_name?: string;
  project_id?: string;
  project_name?: string;
  user_name?: string;
  time_spent?: number;
  description?: string | null;
  created_at?: string;
}

interface IFeedResponse {
  logs?: IFeedTimeLogRow[];
  total?: number;
}

const toHours = (seconds: unknown): number => {
  const n = Number(seconds);
  return Number.isFinite(n) ? Math.round((n / 3600) * 100) / 100 : 0;
};

export const listTimeLogs = defineTool({
  name: "list_time_logs",
  scope: "read",
  title: "List time logs",
  description:
    "Lists individual time log entries. Pass task_id to see logs for a specific task, " +
    "or omit task_id to list your workspace time log entries filtered by optional project_id and date_from/date_to (YYYY-MM-DD).",
  inputSchema: {
    task_id: z.string().uuid().optional().describe("Optional task UUID to list time logs for a specific task."),
    project_id: z.string().uuid().optional().describe("Optional project UUID filter (when task_id is omitted)."),
    date_from: z.string().optional().describe("Start date filter (YYYY-MM-DD)."),
    date_to: z.string().optional().describe("End date filter (YYYY-MM-DD)."),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe("Maximum entries to return (default 20, max 50)."),
    page: z.number().int().min(1).max(1000).optional().describe("Page number (default 1, when task_id is omitted)."),
  },
  run: async ({ api }, args) => {
    const limit = args.limit ?? DEFAULT_LIMIT;

    if (args.task_id) {
      const taskId = assertUuid(args.task_id, "task_id");
      const res = await api.get<ITaskTimeLogsResponse>(`/api/v1/task-time-log/task/${taskId}`);
      const logs = Array.isArray(res?.logs) ? res.logs.slice(0, limit) : [];
      return {
        data: {
          task_id: taskId,
          entries: logs.map((l) => ({
            id: l.id,
            member: l.user_name ?? null,
            minutes: Math.round((Number(l.time_spent) || 0) / 60),
            hours: toHours(l.time_spent),
            note: truncateText(l.description, 200),
            logged_at: l.created_at ?? null,
          })),
          total: Array.isArray(res?.logs) ? res.logs.length : 0,
        },
        targetIds: logs.map((l) => l.id),
      };
    }

    const dateFrom = args.date_from ? assertIsoDate(args.date_from, "date_from") : undefined;
    const dateTo = args.date_to ? assertIsoDate(args.date_to, "date_to") : undefined;
    if ((dateFrom && !dateTo) || (!dateFrom && dateTo)) {
      throw new ToolInputError("Provide both date_from and date_to when filtering by date range.");
    }
    if (dateFrom && dateTo && dateTo < dateFrom) {
      throw new ToolInputError("date_to cannot be before date_from.");
    }

    const res = await api.get<IFeedResponse>("/api/v1/task-time-log/my-time-log-entries", {
      project_id: args.project_id ? assertUuid(args.project_id, "project_id") : undefined,
      date_from: dateFrom,
      date_to: dateTo,
      date_filter: dateFrom && dateTo ? "custom" : undefined,
      page: args.page ?? 1,
      page_size: limit,
    });

    const rows = Array.isArray(res?.logs) ? res.logs.slice(0, limit) : [];
    return {
      data: {
        entries: rows.map((r) => ({
          id: r.id,
          task_id: r.task_id ?? null,
          task_name: truncateText(r.task_name, 150),
          project_id: r.project_id ?? null,
          project_name: r.project_name ?? null,
          member: r.user_name ?? null,
          minutes: Math.round((Number(r.time_spent) || 0) / 60),
          hours: toHours(r.time_spent),
          note: truncateText(r.description, 200),
          logged_at: r.created_at ?? null,
        })),
        total: Number(res?.total ?? rows.length),
        page: args.page ?? 1,
      },
      targetIds: rows.map((r) => r.id),
    };
  },
});
