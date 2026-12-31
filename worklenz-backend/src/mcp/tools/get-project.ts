import { z } from "zod";
import { getBaseUrl } from "../../cron_jobs/helpers";
import { defineTool, ToolInputError } from "./types";

interface IProjectDetail {
  id: string;
  name: string;
  key: string;
  status: string | null;
  client_name: string | null;
  project_owner: string | null;
  start_date: string | null;
  end_date: string | null;
  budget: number | null;
  currency: string | null;
  notes: string | null;
  category_name: string | null;
}

interface IProjectOverview {
  done_task_count: string;
  pending_task_count: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const getProject = defineTool({
  name: "get_project",
  scope: "read",
  title: "Get project",
  description:
    "Returns full details for one Worklenz project: name, key, status, client, owner, dates, budget, " +
    "notes, category and task-completion counts. Pass the project id (UUID).",
  inputSchema: {
    project_id: z.string().uuid().describe("The project's UUID, from list_projects."),
  },
  run: async ({ api, auth }, args) => {
    const id = args.project_id;
    if (!UUID_RE.test(id)) throw new ToolInputError("project_id must be a valid UUID.");

    const [detail, overview] = await Promise.all([
      api.get<IProjectDetail>(`/api/v1/projects/${id}`),
      api.get<IProjectOverview>(`/api/v1/projects/overview/${id}`),
    ]);

    if (!detail) throw new ToolInputError("Project not found, or you don't have access to it.");

    const canViewBudget = auth.planTier === "business" || auth.planTier === "enterprise";
    const baseUrl = getBaseUrl();
    return {
      data: {
        id: detail.id,
        name: detail.name,
        key: detail.key,
        status: detail.status ?? null,
        client: detail.client_name ?? null,
        owner: detail.project_owner ?? null,
        category: detail.category_name ?? null,
        start_date: detail.start_date ?? null,
        end_date: detail.end_date ?? null,
        ...(canViewBudget ? { budget: detail.budget ?? null, currency: detail.currency ?? null } : {}),
        notes: detail.notes ?? null,
        tasks: {
          done: Number(overview?.done_task_count ?? 0),
          pending: Number(overview?.pending_task_count ?? 0),
        },
        link: `${baseUrl}/worklenz/projects/${detail.id}`,
      },
      targetIds: [detail.id],
    };
  },
});
