import { z } from "zod";
import { truncateText } from "./helpers";
import { defineTool } from "./types";

const MAX_TODOS = 50;

type TodoPeriod = "today" | "week" | "month" | "year" | "all";

interface ITodoRow {
  id: string;
  name: string;
  description?: string | null;
  done: boolean;
  created_at?: string;
  updated_at?: string;
}

interface IPeriodBounds {
  startMs: number;
  endMs: number;
}

/**
 * Computes half-open [start, end) bounds matching the Worklenz Todo List UI's
 * period switcher (`dayjs().startOf(unit)` / `endOf(unit)`).
 */
const getPeriodBounds = (period: TodoPeriod, now: Date): IPeriodBounds | null => {
  if (period === "all") return null;

  const year = now.getFullYear();
  const month = now.getMonth();
  const date = now.getDate();

  if (period === "today") {
    const start = new Date(year, month, date);
    const end = new Date(year, month, date + 1);
    return { startMs: start.getTime(), endMs: end.getTime() };
  }
  if (period === "week") {
    const startDate = date - now.getDay();
    const start = new Date(year, month, startDate);
    const end = new Date(year, month, startDate + 7);
    return { startMs: start.getTime(), endMs: end.getTime() };
  }
  if (period === "month") {
    const start = new Date(year, month, 1);
    const end = new Date(year, month + 1, 1);
    return { startMs: start.getTime(), endMs: end.getTime() };
  }
  const start = new Date(year, 0, 1);
  const end = new Date(year + 1, 0, 1);
  return { startMs: start.getTime(), endMs: end.getTime() };
};

const isTimestampInBounds = (value: string | undefined, bounds: IPeriodBounds): boolean => {
  if (!value) return false;
  const ms = Date.parse(value);
  return !Number.isNaN(ms) && ms >= bounds.startMs && ms < bounds.endMs;
};

const isTodoInPeriod = (todo: ITodoRow, bounds: IPeriodBounds | null): boolean => {
  if (!bounds) return true;
  if (isTimestampInBounds(todo.created_at, bounds)) return true;
  return Boolean(todo.done) && isTimestampInBounds(todo.updated_at, bounds);
};

export const getMyTodos = defineTool({
  name: "get_my_todos",
  scope: "read",
  title: "Get my to-do list",
  description:
    "Returns your personal Worklenz to-do list items (up to 50) matching the Worklenz Todo List view. " +
    "Defaults to the current week including completed items; `total` is the full count for the selected period.",
  inputSchema: {
    period: z
      .enum(["today", "week", "month", "year", "all"])
      .optional()
      .describe("Time period to match the Worklenz Todo List view: 'week' (default), 'today', 'month', 'year', or 'all'."),
    include_completed: z
      .boolean()
      .optional()
      .describe("Include completed items (default true to match Worklenz; set false for open items only)."),
    limit: z.number().int().min(1).max(MAX_TODOS).optional().describe("Maximum items to return (default 50, max 50)."),
    search: z.string().max(100).optional().describe("Optional text filter."),
  },
  run: async ({ api }, args) => {
    const period: TodoPeriod = args.period ?? "week";
    const includeCompleted = args.include_completed ?? true;
    const limit = args.limit ?? MAX_TODOS;

    const rows = await api.get<ITodoRow[]>("/api/v1/todo-list", {
      showCompleted: includeCompleted ? "true" : undefined,
      search: args.search?.trim() || undefined,
    });

    const all = Array.isArray(rows) ? rows : [];
    const bounds = getPeriodBounds(period, new Date());
    const filtered = all.filter((t) => isTodoInPeriod(t, bounds));
    const list = filtered.slice(0, limit);
    const completedCount = filtered.filter((t) => Boolean(t.done)).length;

    return {
      data: {
        todos: list.map((t) => ({
          id: t.id,
          name: truncateText(t.name, 200),
          description: truncateText(t.description, 300),
          done: Boolean(t.done),
          created_at: t.created_at ?? null,
        })),
        returned: list.length,
        total: filtered.length,
        open_count: filtered.length - completedCount,
        completed_count: completedCount,
        period,
      },
      targetIds: list.map((t) => t.id),
    };
  },
});
