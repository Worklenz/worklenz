import { z } from "zod";
import { truncateText } from "./helpers";
import { defineTool } from "./types";

const MAX_TODOS = 50;

interface ITodoRow {
  id: string;
  name: string;
  description?: string | null;
  done: boolean;
  created_at?: string;
}

export const getMyTodos = defineTool({
  name: "get_my_todos",
  scope: "read",
  title: "Get my to-do list",
  description: "Returns your personal Worklenz to-do list items (up to 50).",
  inputSchema: {
    include_completed: z.boolean().optional().describe("Include completed items (default false)."),
    search: z.string().max(100).optional().describe("Optional text filter."),
  },
  run: async ({ api }, args) => {
    const rows = await api.get<ITodoRow[]>("/api/v1/todo-list", {
      showCompleted: args.include_completed ? "true" : undefined,
      search: args.search?.trim() || undefined,
    });
    const list = Array.isArray(rows) ? rows.slice(0, MAX_TODOS) : [];

    return {
      data: {
        todos: list.map((t) => ({
          id: t.id,
          name: truncateText(t.name, 200),
          description: truncateText(t.description, 300),
          done: Boolean(t.done),
          created_at: t.created_at ?? null,
        })),
        total: Array.isArray(rows) ? rows.length : 0,
      },
      targetIds: list.map((t) => t.id),
    };
  },
});
