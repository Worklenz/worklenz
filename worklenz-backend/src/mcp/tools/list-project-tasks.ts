import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { assertUuid, truncateText } from "./helpers";
import { defineTool } from "./types";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

interface ITaskItem {
  id: string;
  name: string;
  task_no?: number;
  task_key?: string;
  status?: string;
  status_name?: string;
  priority?: string;
  priority_name?: string;
  priority_value?: string;
  end_date?: string | null;
  phase_id?: string | null;
  phase_name?: string | null;
  is_complete?: boolean;
  done?: boolean;
  sub_tasks_count?: number;
  names?: Array<{ name?: string }>;
}

interface ITaskGroup {
  id: string;
  name: string;
  tasks?: ITaskItem[];
}

interface IStatus {
  id: string;
  name: string;
}

export const listProjectTasks = defineTool({
  name: "list_project_tasks",
  scope: "read",
  title: "List project tasks",
  description:
    "Lists tasks in a specific Worklenz project. Optionally filter by status name, phase/sprint id, or search text. " +
    "Returns up to 25 tasks by default (maximum 50).",
  inputSchema: {
    project_id: z.string().uuid().describe("The project UUID."),
    status: z.string().max(100).optional().describe("Filter by status name (case-insensitive), e.g. 'In Progress'."),
    phase_id: z.string().uuid().optional().describe("Filter by phase or sprint UUID (from list_phases)."),
    search: z.string().max(100).optional().describe("Optional text to match in the task name."),
    limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe("Maximum tasks to return (default 25, max 50)."),
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const limit = args.limit ?? DEFAULT_LIMIT;

    let statusIds: string | undefined;
    const statuses = await api.get<IStatus[]>("/api/v1/statuses", { project: projectId });
    const statusList = Array.isArray(statuses) ? statuses : [];
    const statusById = new Map(statusList.map((s) => [s.id, s.name]));

    if (args.status) {
      const match = statusList.find((s) => s.name.toLowerCase() === args.status!.trim().toLowerCase());
      if (!match) {
        return { data: { tasks: [], total: 0, note: `No status named "${args.status}" in this project.` } };
      }
      statusIds = match.id;
    }

    const query: Record<string, string | number | undefined> = {
      group: args.phase_id ? "phase" : "status",
      size: limit,
      index: 1,
      search: args.search?.trim() || undefined,
      statuses: statusIds,
      phases: args.phase_id ? assertUuid(args.phase_id, "phase_id") : undefined,
    };

    const groups = await api.get<ITaskGroup[]>(`/api/v1/tasks/list/v2/${projectId}`, query);
    const groupList = Array.isArray(groups) ? groups : [];

    const flattened: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    const baseUrl = getBaseUrl();

    for (const group of groupList) {
      for (const task of group.tasks ?? []) {
        if (!task?.id || seen.has(task.id)) continue;
        seen.add(task.id);
        if (flattened.length >= limit) break;
        flattened.push({
          id: task.id,
          name: truncateText(task.name, 200),
          task_key: task.task_key ?? (task.task_no !== undefined ? `#${task.task_no}` : null),
          status: task.status_name ?? (task.status ? statusById.get(task.status) ?? null : null) ?? (args.phase_id ? null : group.name ?? null),
          priority: task.priority_name ?? task.priority_value ?? null,
          phase_id: task.phase_id ?? null,
          phase_name: task.phase_name ?? null,
          due_date: task.end_date ?? null,
          done: Boolean(task.is_complete ?? task.done),
          sub_tasks_count: Number(task.sub_tasks_count ?? 0),
          assignees: (task.names ?? []).map((n) => n.name).filter(Boolean),
          link: `${baseUrl}/worklenz/projects/${projectId}?task=${task.id}`,
        });
      }
      if (flattened.length >= limit) break;
    }

    return {
      data: {
        project_id: projectId,
        tasks: flattened,
        returned: flattened.length,
      },
      targetIds: flattened.map((t) => t.id as string),
    };
  },
});
