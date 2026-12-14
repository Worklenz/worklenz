import { z } from "zod";
import { assertUuid } from "./helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

export const manageTodo = defineTool({
  name: "manage_todo",
  scope: "write",
  title: "Create or complete to-do",
  description:
    "Adds a personal to-do item or marks an existing personal to-do item as done/undone. " +
    "For 'create', pass name (and optional description). For 'set_done', pass todo_id and done (boolean).",
  inputSchema: {
    action: z.enum(["create", "set_done"]).describe("Whether to 'create' a new to-do or 'set_done' on an existing one."),
    name: z.string().min(1).max(200).optional().describe("To-do title (required for 'create')."),
    description: z.string().max(1000).optional().describe("Optional to-do description (for 'create')."),
    todo_id: z.string().uuid().optional().describe("To-do UUID (required for 'set_done')."),
    done: z.boolean().optional().describe("Completion state (required for 'set_done')."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    if (args.action === "create") {
      const name = args.name?.trim();
      if (!name) throw new ToolInputError("name is required when action is 'create'.");
      await api.post("/api/v1/todo-list", {
        name,
        description: args.description?.trim() ?? null,
        color_code: "#1890ff",
      });
      return {
        data: { created: true, name },
      };
    }

    if (!args.todo_id) throw new ToolInputError("todo_id is required when action is 'set_done'.");
    if (args.done === undefined) throw new ToolInputError("done (boolean) is required when action is 'set_done'.");
    const todoId = assertUuid(args.todo_id, "todo_id");

    await api.put(`/api/v1/todo-list/status/${todoId}`, { done: args.done });
    return {
      data: { todo_id: todoId, done: args.done },
      targetIds: [todoId],
    };
  },
});
