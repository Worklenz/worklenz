import { z } from "zod";
import { assertUuid, truncateText } from "./helpers";
import { defineTool } from "./types";

const MAX_SUBTASKS = 50;

interface ISubtaskRow {
  id: string;
  name: string;
  status_name?: string;
  priority_name?: string;
  end_date?: string | null;
  completed_at?: string | null;
  names?: Array<{ name?: string }>;
  assignees?: Array<string | { name?: string }>;
}

export const listSubtasks = defineTool({
  name: "list_subtasks",
  scope: "read",
  title: "List subtasks",
  description: "Lists subtasks belonging to a parent task (up to 50). Pass the parent task_id UUID.",
  inputSchema: {
    task_id: z.string().uuid().describe("The parent task UUID."),
  },
  run: async ({ api }, args) => {
    const taskId = assertUuid(args.task_id, "task_id");
    const rows = await api.get<ISubtaskRow[]>(`/api/v1/sub-tasks/${taskId}`);
    const list = Array.isArray(rows) ? rows.slice(0, MAX_SUBTASKS) : [];

    return {
      data: {
        parent_task_id: taskId,
        subtasks: list.map((s) => ({
          id: s.id,
          name: truncateText(s.name, 200),
          status: s.status_name ?? null,
          priority: s.priority_name ?? null,
          due_date: s.end_date ?? null,
          completed: Boolean(s.completed_at),
          assignees: Array.isArray(s.assignees)
            ? s.assignees.map((a) => (typeof a === "string" ? a : a?.name ?? "")).filter(Boolean)
            : (s.names ?? []).map((n) => n.name).filter(Boolean),
        })),
        total: Array.isArray(rows) ? rows.length : 0,
      },
      targetIds: list.map((s) => s.id),
    };
  },
});
