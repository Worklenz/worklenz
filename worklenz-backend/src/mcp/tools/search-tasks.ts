import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { defineTool, ToolInputError } from "./types";

const DEFAULT_LIMIT = 25;

interface ITaskRow {
  id: string;
  name: string;
  task_no: number;
  project_id: string;
  project_name: string;
  project_key: string;
}

interface ISearchResult {
  total: number | string;
  data: ITaskRow[];
}

export const searchTasks = defineTool({
  name: "search_tasks",
  scope: "read",
  title: "Search tasks",
  description:
    "Searches tasks by name or task number (e.g. KEY-42) across all projects you can access. " +
    "Returns id, name, task number and which project each task belongs to. " +
    "Returns up to 25 results by default (maximum 100). Use get_task to fetch full details of a result.",
  inputSchema: {
    search: z.string().min(1).max(200).describe("Text to find in the task name or task number (e.g. 'homepage' or 'WEB-12')."),
    limit: z.number().int().min(1).max(100).optional().describe("Maximum tasks to return (default 25)."),
  },
  run: async ({ api }, args) => {
    const size = args.limit ?? DEFAULT_LIMIT;
    if (!args.search.trim()) throw new ToolInputError("search must not be empty.");

    const result = await api.get<ISearchResult>("/api/v1/tasks/quick-search", {
      search: args.search.trim(),
      size,
      index: 1,
    });

    const rows = result?.data ?? (Array.isArray(result) ? (result as ITaskRow[]) : []);
    const baseUrl = getBaseUrl();

    return {
      data: {
        tasks: rows.map((t) => ({
          id: t.id,
          name: t.name,
          task_no: `${t.project_key}-${t.task_no}`,
          project_id: t.project_id,
          project_name: t.project_name,
          link: `${baseUrl}/worklenz/projects/${t.project_id}?task=${t.id}`,
        })),
        total: Number(result?.total ?? rows.length),
      },
      targetIds: rows.map((t) => t.id),
    };
  },
});
