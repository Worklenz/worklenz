import { z } from "zod";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface IStatus {
  id: string;
  name: string;
  category_name: string | null;
}

export const updateTaskStatus = defineTool({
  name: "update_task_status",
  scope: "write",
  title: "Update task status",
  annotations: { destructiveHint: false, idempotentHint: true },
  description:
    "Changes the status of a task. Pass the task id, the project id and the new status name " +
    "(e.g. \"In Progress\", \"Done\"). The match is case-insensitive. " +
    "Returns the new status. Guests cannot update tasks.",
  inputSchema: {
    task_id: z.string().uuid().describe("The task's UUID."),
    project_id: z.string().uuid().describe("The project UUID the task belongs to."),
    status: z.string().min(1).max(100).describe("The status name to set, e.g. \"Done\". Case-insensitive."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const { task_id, project_id, status } = args;
    if (!UUID_RE.test(task_id)) throw new ToolInputError("task_id must be a valid UUID.");
    if (!UUID_RE.test(project_id)) throw new ToolInputError("project_id must be a valid UUID.");

    const taskView = await api.get<{ task?: { id?: string; project_id?: string } }>("/api/v1/tasks/info", {
      task_id,
      project_id,
    });
    if (!taskView?.task?.id || taskView.task.project_id !== project_id) {
      throw new ToolInputError("Task not found in the specified project, or you don't have access to it.");
    }

    const statuses = await api.get<IStatus[]>("/api/v1/statuses", { project: project_id });
    const list = Array.isArray(statuses) ? statuses : [];
    if (!list.length) throw new ToolInputError("No statuses found for this project. Check the project id.");

    const target = list.find((s) => s.name.toLowerCase() === status.trim().toLowerCase());
    if (!target) {
      const names = list.map((s) => s.name).join(", ");
      throw new ToolInputError(`Unknown status "${status}". Valid statuses for this project: ${names}.`);
    }

    await api.put(`/api/v1/tasks/status/${target.id}/${task_id}`, { project_id });

    return {
      data: {
        task_id,
        new_status: target.name,
        new_status_id: target.id,
      },
      targetIds: [task_id],
    };
  },
});
