import { z } from "zod";
import { assertUuid } from "./helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

export const deleteTask = defineTool({
  name: "delete_task",
  scope: "write",
  title: "Delete task",
  annotations: { destructiveHint: true, idempotentHint: true },
  description:
    "Permanently deletes a task (and its subtasks) from a Worklenz project. " +
    "Requires both task_id and project_id. Only use when the user explicitly asks to delete a task.",
  inputSchema: {
    task_id: z.string().uuid().describe("The task UUID to delete."),
    project_id: z.string().uuid().describe("The project UUID the task belongs to."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const taskId = assertUuid(args.task_id, "task_id");
    const projectId = assertUuid(args.project_id, "project_id");

    const viewModel = await api.get<{ task?: { id?: string; project_id?: string; name?: string } }>(
      "/api/v1/tasks/info",
      { task_id: taskId, project_id: projectId }
    );
    if (!viewModel?.task?.id || viewModel.task.project_id !== projectId) {
      throw new ToolInputError("Task not found in the specified project, or you don't have access to it.");
    }

    await api.del(`/api/v1/tasks/${taskId}`);
    return {
      data: { deleted: true, task_id: taskId, project_id: projectId, name: viewModel.task.name ?? null },
      targetIds: [taskId],
    };
  },
});
