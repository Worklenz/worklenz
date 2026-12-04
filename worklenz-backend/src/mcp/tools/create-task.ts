import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { defineTool, idempotencyKeySchema, ToolInputError } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface IStatus {
  id: string;
  name: string;
  category_name: string | null;
  is_done: boolean;
}

// create_task() SQL returns get_task_form_view_model, so the body is a view model
// with the new task nested under a "task" key.
interface ICreatedTask {
  task?: {
    id: string;
    name: string;
    task_key?: string;  // "PROJECT_KEY-N" e.g. "IT-7"
  };
}

/**
 * Returns the id of the first "todo" status for the project.
 * Statuses are returned ordered by sort_order; the first non-done status is in the
 * todo category (Worklenz always places todo statuses at the top).
 */
const resolveTodoStatusId = async (
  api: { get: <T>(path: string, query?: Record<string, string | number | undefined>) => Promise<T> },
  projectId: string,
): Promise<string | null> => {
  const statuses = await api.get<IStatus[]>("/api/v1/statuses", { project: projectId });
  const list = Array.isArray(statuses) ? statuses : [];
  if (!list.length) return null;
  // Prefer a status whose category name contains "todo" (case-insensitive) first,
  // then fall back to the first non-done status, then the very first status.
  const todoByName = list.find((s) => !s.is_done && s.category_name?.toLowerCase().includes("todo"));
  if (todoByName) return todoByName.id;
  const firstNonDone = list.find((s) => !s.is_done);
  return firstNonDone?.id ?? list[0].id;
};

export const createTask = defineTool({
  name: "create_task",
  scope: "write",
  title: "Create task",
  description:
    "Creates a new task in a Worklenz project. Returns the new task id, name and task number. " +
    "Requires the project id and a task name. " +
    "If status_id is omitted the task is placed in the project's first 'todo' category status automatically. " +
    "Guests cannot create tasks.",
  inputSchema: {
    project_id:  z.string().uuid().describe("The project to create the task in."),
    name:        z.string().min(1).max(500).describe("Task name (required)."),
    description: z.string().max(5000).optional().describe("Task description (plain text)."),
    status_id:   z.string().uuid().optional().describe(
      "Status UUID to assign (from get_project or update_task_status). " +
      "If omitted the task is created in the project's default 'todo' status.",
    ),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const { project_id, name, description } = args;
    if (!UUID_RE.test(project_id)) throw new ToolInputError("project_id must be a valid UUID.");

    let statusId = args.status_id;
    if (statusId && !UUID_RE.test(statusId)) throw new ToolInputError("status_id must be a valid UUID.");

    // Auto-resolve the first "todo" status when none is supplied.
    if (!statusId) {
      statusId = (await resolveTodoStatusId(api, project_id)) ?? undefined;
    }

    const body: Record<string, unknown> = { project_id, name: name.trim() };
    if (description) body.description = description;
    if (statusId)    body.status_id    = statusId;

    const result = await api.post<ICreatedTask>("/api/v1/tasks", body);
    const task = result?.task;
    if (!task?.id) throw new Error("Task was not created.");

    const baseUrl = getBaseUrl();
    return {
      data: {
        id:        task.id,
        name:      task.name,
        task_key:  task.task_key ?? null,
        status_id: statusId ?? null,
        link: `${baseUrl}/worklenz/projects/${project_id}?task=${task.id}`,
      },
      targetIds: [task.id],
    };
  },
});
