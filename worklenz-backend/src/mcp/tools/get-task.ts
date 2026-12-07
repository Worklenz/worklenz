import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { defineTool, ToolInputError } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

interface IAssigneeTag {
  name?: string;
}

interface ITaskViewModel {
  task?: {
    id: string;
    name: string;
    task_no: number;
    description: string | null;
    project_id: string;
    status_id: string | null;
    priority_id: string | null;
    start_date: string | null;
    end_date: string | null;
    total_hours: number | null;
    total_minutes: number | null;
    // After controller processing, assignees becomes an array of team_member_id strings
    // but names (display names) are in task.names
    names?: IAssigneeTag[];
    labels: Array<{ name: string }>;
    sub_tasks_count: number;
    is_complete?: boolean;
    done: boolean;
  };
  statuses?: Array<{ id: string; name: string }>;
  priorities?: IPriority[];
}

interface IComment {
  id: string;
  content: string;
  created_at: string;
  member_name: string | null;
}

const MAX_COMMENTS = 10;

export const getTask = defineTool({
  name: "get_task",
  scope: "read",
  title: "Get task",
  description:
    "Returns full details for one task: name, status (with its category from task_statuses), " +
    "priority, assignees, dates, description and " +
    `the ${MAX_COMMENTS} most recent comments. Pass the task id and the project id it belongs to.`,
  inputSchema: {
    task_id:    z.string().uuid().describe("The task's UUID (from search_tasks or list_projects)."),
    project_id: z.string().uuid().describe("The project UUID the task belongs to."),
  },
  run: async ({ api }, args) => {
    const { task_id, project_id } = args;
    if (!UUID_RE.test(task_id))    throw new ToolInputError("task_id must be a valid UUID.");
    if (!UUID_RE.test(project_id)) throw new ToolInputError("project_id must be a valid UUID.");

    // Fetch task details, full project statuses (with category), and comments in parallel.
    const [viewModel, projectStatuses, comments] = await Promise.all([
      api.get<ITaskViewModel>("/api/v1/tasks/info", { task_id, project_id }),
      api.get<IStatus[]>("/api/v1/statuses", { project: project_id }),
      api.get<IComment[]>(`/api/v1/task-comments/${task_id}`).catch(() => [] as IComment[]),
    ]);

    const task = viewModel?.task;
    if (!task) throw new ToolInputError("Task not found, or you don't have access to it.");

    // Resolve status: match task.status_id against the project's task_statuses (with category info)
    const statusList = Array.isArray(projectStatuses) ? projectStatuses : [];
    const matchedStatus = statusList.find((s) => s.id === task.status_id) ?? null;

    // Resolve priority name from the priorities returned in the view model
    const priorityList: IPriority[] = Array.isArray(viewModel?.priorities) ? viewModel!.priorities : [];
    const matchedPriority = priorityList.find((p) => p.id === task.priority_id) ?? null;

    // Assignee display names are in task.names after the controller processes task.assignees
    const assigneeNames = (task.names ?? []).map((n) => n.name ?? "").filter(Boolean);

    const baseUrl = getBaseUrl();
    const recentComments = Array.isArray(comments)
      ? comments.slice(-MAX_COMMENTS).reverse().map((c) => ({
          author: c.member_name ?? "Unknown",
          content: c.content,
          date:    c.created_at,
        }))
      : [];

    return {
      data: {
        id:       task.id,
        name:     task.name,
        task_no:  task.task_no,
        status: matchedStatus
          ? {
              id:       matchedStatus.id,
              name:     matchedStatus.name,
              category: matchedStatus.category_name ?? null,
              is_done:  matchedStatus.is_done,
            }
          : { id: task.status_id ?? null, name: null, category: null, is_done: false },
        priority:  matchedPriority?.name ?? null,
        assignees: assigneeNames,
        labels:    (task.labels ?? []).map((l) => l.name),
        start_date:  task.start_date ?? null,
        end_date:    task.end_date ?? null,
        estimated_hours:
          task.total_hours != null || task.total_minutes != null
            ? Math.round((Number(task.total_hours ?? 0) + Number(task.total_minutes ?? 0) / 60) * 100) / 100
            : null,
        description: task.description
          ? task.description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 500)
          : null,
        subtask_count:   task.sub_tasks_count ?? 0,
        completed:       Boolean(task.is_complete ?? task.done),
        recent_comments: recentComments,
        link: `${baseUrl}/worklenz/projects/${project_id}?task=${task.id}`,
      },
      targetIds: [task.id],
    };
  },
});
