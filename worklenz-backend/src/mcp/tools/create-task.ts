import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { IApiClient } from "../api-client";
import {
  assertIsoDate,
  assertMembersInProject,
  assertPhaseInProject,
  assertUuid,
  markdownToDescriptionHtml,
} from "./helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

interface IStatus {
  id: string;
  name: string;
  category_name: string | null;
  is_done: boolean;
}

interface IPriority {
  id: string;
  name: string;
}

interface ICreatedTask {
  id: string;
  name: string;
  task_key?: string;
}

const resolveStatus = async (
  api: IApiClient,
  projectId: string,
  statusIdArg?: string,
  statusNameArg?: string
): Promise<{ id: string | null; name: string | null }> => {
  const statuses = await api.get<IStatus[]>("/api/v1/statuses", { project: projectId });
  const list = Array.isArray(statuses) ? statuses : [];
  if (!list.length) {
    if (statusIdArg || statusNameArg) {
      throw new ToolInputError("No statuses found for this project.");
    }
    return { id: null, name: null };
  }

  if (statusIdArg) {
    const byId = list.find((s) => s.id === statusIdArg);
    if (!byId) {
      throw new ToolInputError(
        `Unknown status_id "${statusIdArg}". Valid statuses: ${list.map((s) => s.name).join(", ")}.`
      );
    }
    return { id: byId.id, name: byId.name };
  }
  if (statusNameArg) {
    const byName = list.find((s) => s.name.toLowerCase() === statusNameArg.trim().toLowerCase());
    if (!byName) {
      throw new ToolInputError(
        `Unknown status "${statusNameArg}". Valid statuses: ${list.map((s) => s.name).join(", ")}.`
      );
    }
    return { id: byName.id, name: byName.name };
  }

  // The list starts with the "Doing" category, so the first open status is not a to-do one.
  const todo = list.find((s) => s.category_name?.replace(/\s+/g, "").toLowerCase() === "todo");
  if (todo) return { id: todo.id, name: todo.name };
  const firstNonDone = list.find((s) => !s.is_done);
  const chosen = firstNonDone ?? list[0];
  return { id: chosen.id, name: chosen.name };
};

const resolvePriorityId = async (api: IApiClient, name: string): Promise<string> => {
  const priorities = await api.get<IPriority[]>("/api/v1/task-priorities");
  const list = Array.isArray(priorities) ? priorities : [];
  const match = list.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  if (!match) {
    throw new ToolInputError(
      `Unknown priority "${name}". Valid priorities: ${list.map((p) => p.name).join(", ") || "none"}.`
    );
  }
  return match.id;
};

export const createTask = defineTool({
  name: "create_task",
  scope: "write",
  title: "Create task",
  description:
    "Creates a new task (or subtask if parent_task_id is provided) in a Worklenz project. " +
    "Optionally assign it to a phase or sprint (phase_id), set priority, start/end dates, estimated minutes, or assignees. " +
    "If status_id is omitted the task is placed in the project's default 'todo' status. Guests cannot create tasks.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project to create the task in."),
    name: z.string().min(1).max(100).describe("Task name (required, max 100 chars)."),
    description: z.string().max(3500).optional().describe("Task description (supports Markdown, converted to rich text)."),
    status: z.string().max(100).optional().describe(
      "Status name (case-insensitive, e.g. 'In Progress'). Defaults to the project's first 'todo' status."
    ),
    status_id: z.string().uuid().optional().describe(
      "Status UUID to assign (alternative to status). Defaults to the project's first 'todo' status."
    ),
    priority: z.string().max(50).optional().describe("Priority name, e.g. 'Low', 'Medium', 'High', 'Urgent'."),
    phase_id: z.string().uuid().optional().describe(
      "Optional phase or sprint UUID (from list_phases) to place the task into."
    ),
    parent_task_id: z.string().uuid().optional().describe(
      "Optional parent task UUID to create this task as a subtask."
    ),
    start_date: z.string().optional().describe("Optional start date in YYYY-MM-DD format."),
    end_date: z.string().optional().describe("Optional due/end date in YYYY-MM-DD format."),
    estimated_minutes: z.number().int().min(0).max(60000).optional().describe("Estimated effort in minutes."),
    assignee_ids: z.array(z.string().uuid()).max(20).optional().describe(
      "Optional array of project_member_id UUIDs (from list_project_members) to assign."
    ),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const name = args.name.trim();
    if (!name) throw new ToolInputError("name must not be empty.");

    const validatedStatusId = args.status_id ? assertUuid(args.status_id, "status_id") : undefined;
    const resolvedStatus = await resolveStatus(api, projectId, validatedStatusId, args.status);
    const statusId = resolvedStatus.id ?? undefined;

    const priorityId = args.priority ? await resolvePriorityId(api, args.priority) : undefined;

    if (args.phase_id) {
      await assertPhaseInProject(api, projectId, args.phase_id);
    }
    if (args.parent_task_id) {
      const parentId = assertUuid(args.parent_task_id, "parent_task_id");
      const parentView = await api.get<{ task?: { id?: string; project_id?: string } }>("/api/v1/tasks/info", {
        task_id: parentId,
        project_id: projectId,
      });
      if (!parentView?.task?.id || parentView.task.project_id !== projectId) {
        throw new ToolInputError("parent_task_id was not found in the specified project.");
      }
    }

    const startDate = args.start_date ? assertIsoDate(args.start_date, "start_date") : undefined;
    const endDate = args.end_date ? assertIsoDate(args.end_date, "end_date") : undefined;
    if (startDate && endDate && endDate < startDate) {
      throw new ToolInputError("end_date cannot be before start_date.");
    }

    const assignees = args.assignee_ids?.length
      ? await assertMembersInProject(api, projectId, args.assignee_ids)
      : undefined;

    const body: Record<string, unknown> = { project_id: projectId, name };
    if (args.description) body.description = markdownToDescriptionHtml(args.description);
    if (statusId) body.status_id = statusId;
    if (priorityId) body.priority_id = priorityId;
    if (args.phase_id) body.phase_id = args.phase_id;
    if (args.parent_task_id) body.parent_task_id = args.parent_task_id;
    if (startDate) body.start = `${startDate}T00:00:00.000Z`;
    if (endDate) body.end = `${endDate}T23:59:59.000Z`;
    if (args.estimated_minutes !== undefined) {
      body.total_hours = Math.floor(args.estimated_minutes / 60);
      body.total_minutes = args.estimated_minutes % 60;
    }
    if (assignees) body.assignees = assignees;

    // The API answers with the task form's view model, which holds the new task under `task`.
    const { task } = (await api.post<{ task?: ICreatedTask }>("/api/v1/tasks", body)) ?? {};
    if (!task?.id) throw new Error("Task was not created.");

    const baseUrl = getBaseUrl();
    return {
      data: {
        id: task.id,
        name: task.name,
        task_key: task.task_key ?? null,
        status: resolvedStatus.name,
        status_id: statusId ?? null,
        phase_id: args.phase_id ?? null,
        parent_task_id: args.parent_task_id ?? null,
        link: `${baseUrl}/worklenz/projects/${projectId}?task=${task.id}`,
      },
      targetIds: [task.id],
    };
  },
});
