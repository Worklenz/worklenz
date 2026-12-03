import { z } from "zod";
import {
  assertIsoDate,
  assertMembersInProjectRecords,
  assertPhaseInProject,
  assertUuid,
  markdownToDescriptionHtml,
} from "./helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

interface ITaskViewModel {
  task?: {
    id: string;
    name: string;
    description: string | null;
    project_id: string;
    status_id: string | null;
    priority_id: string | null;
    start_date: string | null;
    end_date: string | null;
    updated_at?: string;
    total_hours?: number | null;
    total_minutes: number | null;
    assignees?: string[];
    labels?: Array<string | { id?: string; name?: string }>;
  };
}

interface IStatus {
  id: string;
  name: string;
}

interface IPriority {
  id: string;
  name: string;
}

export const updateTask = defineTool({
  name: "update_task",
  scope: "write",
  title: "Update task",
  annotations: { destructiveHint: false, idempotentHint: true },
  description:
    "Updates an existing task's name, description, status, priority, dates, estimated minutes, assignees, or phase/sprint. " +
    "Pass task_id, project_id, and only the fields you want to change. Pass phase_id as null to remove a task from its phase/sprint.",
  inputSchema: {
    task_id: z.string().uuid().describe("The task UUID to update."),
    project_id: z.string().uuid().describe("The project UUID the task belongs to."),
    name: z.string().min(1).max(100).optional().describe("New task name (max 100 chars)."),
    description: z.string().max(3500).optional().describe("New task description (supports Markdown, converted to rich text)."),
    status: z.string().min(1).max(100).optional().describe("New status name (case-insensitive)."),
    priority: z.string().min(1).max(50).optional().describe("New priority name, e.g. 'Low', 'Medium', 'High', 'Urgent'."),
    start_date: z.string().nullable().optional().describe("Start date (YYYY-MM-DD) or null to clear."),
    end_date: z.string().nullable().optional().describe("Due/end date (YYYY-MM-DD) or null to clear."),
    estimated_minutes: z.number().int().min(0).max(60000).optional().describe("Estimated effort in minutes."),
    assignee_ids: z.array(z.string().uuid()).max(20).optional().describe(
      "Full list of project_member_id UUIDs (from list_project_members) to assign to this task."
    ),
    phase_id: z.string().uuid().nullable().optional().describe(
      "Phase or sprint UUID (from list_phases) to move this task into, or null to unassign."
    ),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const taskId = assertUuid(args.task_id, "task_id");
    const projectId = assertUuid(args.project_id, "project_id");

    const hasFieldUpdates =
      args.name !== undefined ||
      args.description !== undefined ||
      args.status !== undefined ||
      args.priority !== undefined ||
      args.start_date !== undefined ||
      args.end_date !== undefined ||
      args.estimated_minutes !== undefined ||
      args.assignee_ids !== undefined;

    if (!hasFieldUpdates && args.phase_id === undefined) {
      throw new ToolInputError("Provide at least one field to update.");
    }

    // Always verify the task exists and belongs to the specified project before any update.
    const viewModel = await api.get<ITaskViewModel>("/api/v1/tasks/info", {
      task_id: taskId,
      project_id: projectId,
    });
    const existing = viewModel?.task;
    if (!existing?.id || existing.project_id !== projectId) {
      throw new ToolInputError("Task not found in the specified project, or you don't have access to it.");
    }

    // Validate phase ownership before mutating anything.
    if (args.phase_id !== undefined && args.phase_id !== null) {
      await assertPhaseInProject(api, projectId, args.phase_id);
    }

    if (hasFieldUpdates) {

      let statusId = existing.status_id;
      if (args.status !== undefined) {
        const statuses = await api.get<IStatus[]>("/api/v1/statuses", { project: projectId });
        const list = Array.isArray(statuses) ? statuses : [];
        const target = list.find((s) => s.name.toLowerCase() === args.status!.trim().toLowerCase());
        if (!target) {
          throw new ToolInputError(`Unknown status "${args.status}". Valid statuses: ${list.map((s) => s.name).join(", ")}.`);
        }
        statusId = target.id;
      }

      let priorityId = existing.priority_id;
      if (args.priority !== undefined) {
        const priorities = await api.get<IPriority[]>("/api/v1/task-priorities");
        const list = Array.isArray(priorities) ? priorities : [];
        const target = list.find((p) => p.name.toLowerCase() === args.priority!.trim().toLowerCase());
        if (!target) {
          throw new ToolInputError(`Unknown priority "${args.priority}". Valid priorities: ${list.map((p) => p.name).join(", ")}.`);
        }
        priorityId = target.id;
      }

      const startDate =
        args.start_date === undefined
          ? existing.start_date
          : args.start_date === null
            ? null
            : `${assertIsoDate(args.start_date, "start_date")}T00:00:00.000Z`;
      const endDate =
        args.end_date === undefined
          ? existing.end_date
          : args.end_date === null
            ? null
            : `${assertIsoDate(args.end_date, "end_date")}T23:59:59.000Z`;

      if (startDate && endDate && new Date(endDate).getTime() < new Date(startDate).getTime()) {
        throw new ToolInputError("end_date cannot be before start_date.");
      }

      const assignees =
        args.assignee_ids !== undefined
          ? (await assertMembersInProjectRecords(api, projectId, args.assignee_ids)).map((m) => m.team_member_id)
          : existing.assignees ?? [];

      const labels = (existing.labels ?? [])
        .map((l) => (typeof l === "string" ? l : l?.name ?? ""))
        .filter(Boolean);

      const totalMinutes =
        args.estimated_minutes !== undefined
          ? args.estimated_minutes
          : (existing.total_hours ?? 0) * 60 + (existing.total_minutes ?? 0);

      const nextName = args.name !== undefined ? args.name.trim() : existing.name;
      if (!nextName) throw new ToolInputError("name must not be empty.");

      await api.put(`/api/v1/tasks/${taskId}`, {
        id: taskId,
        project_id: projectId,
        name: nextName,
        description:
          args.description !== undefined
            ? markdownToDescriptionHtml(args.description)
            : existing.description ?? "",
        status_id: statusId,
        priority_id: priorityId,
        // update_task reads the dates from "start" and "end".
        start: startDate,
        end: endDate,
        expected_updated_at: existing.updated_at,
        total_hours: Math.floor(totalMinutes / 60),
        total_minutes: totalMinutes % 60,
        assignees,
        labels,
      });
    }

    if (args.phase_id !== undefined) {
      await api.put(`/api/v1/tasks/${taskId}/group`, {
        project_id: projectId,
        group_type: "phase",
        group_value: args.phase_id ?? "null",
      });
    }

    return {
      data: {
        task_id: taskId,
        project_id: projectId,
        updated: true,
        ...(args.phase_id !== undefined ? { phase_id: args.phase_id } : {}),
      },
      targetIds: [taskId],
    };
  },
});
