import { z } from "zod";
import { ApiError } from "../api-client";
import { defineTool, ToolInputError } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface IProjectDetail {
  id: string;
  name: string;
  budget: number | null;
  currency: string | null;
  man_days: number | null;
  working_days: number | null;
  hours_per_day: number | null;
  start_date: string | null;
  end_date: string | null;
}

interface IFinanceTask {
  actual_cost?: number | string | null;
  estimated_cost?: number | string | null;
  logged_seconds?: number | string | null;
  estimated_seconds?: number | string | null;
}

interface IFinanceResult {
  data?: IFinanceTask[];
}

const sumField = (rows: IFinanceTask[], field: keyof IFinanceTask): number =>
  rows.reduce((acc, r) => acc + (Number(r[field]) || 0), 0);

export const getProjectBudget = defineTool({
  name: "get_project_budget",
  scope: "read",
  title: "Get project budget",
  description:
    "Returns the budget and financial summary for a project: the budget ceiling, currency, " +
    "estimated vs actual cost (when Finance is enabled and you have finance access), " +
    "and estimated vs logged hours. Pass the project id.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project's UUID, from list_projects."),
  },
  run: async ({ api }, args) => {
    const { project_id } = args;
    if (!UUID_RE.test(project_id)) throw new ToolInputError("project_id must be a valid UUID.");

    const detail = await api.get<IProjectDetail>(`/api/v1/projects/${project_id}`);
    if (!detail) throw new ToolInputError("Project not found, or you don't have access to it.");

    let finance: { actual_cost: number; estimated_cost: number; logged_hours: number; estimated_hours: number } | null = null;
    try {
      const result = await api.get<IFinanceResult>(`/api/v1/project-finance/project/${project_id}/tasks`);
      const rows: IFinanceTask[] = result?.data ?? (Array.isArray(result) ? (result as IFinanceTask[]) : []);
      if (rows.length) {
        finance = {
          actual_cost:      Math.round(sumField(rows, "actual_cost") * 100) / 100,
          estimated_cost:   Math.round(sumField(rows, "estimated_cost") * 100) / 100,
          logged_hours:     Math.round((sumField(rows, "logged_seconds") / 3600) * 100) / 100,
          estimated_hours:  Math.round((sumField(rows, "estimated_seconds") / 3600) * 100) / 100,
        };
      }
    } catch (err) {
      if (!(err instanceof ApiError) || (err.status !== 403 && err.status !== 404)) throw err;
      // Finance module not accessible — continue with plan-level data only.
    }

    const estimatedHours = detail.man_days != null && detail.hours_per_day != null
      ? Math.round(detail.man_days * detail.hours_per_day * 100) / 100
      : null;

    return {
      data: {
        project_id: detail.id,
        project_name: detail.name,
        budget: detail.budget ?? null,
        currency: detail.currency ?? null,
        start_date: detail.start_date ?? null,
        end_date: detail.end_date ?? null,
        planned_days: detail.working_days ?? detail.man_days ?? null,
        planned_hours: estimatedHours,
        ...(finance ?? { finance_note: "Finance data is not available. You may not have Finance permission on this project, or the Finance module may not be enabled." }),
      },
      targetIds: [detail.id],
    };
  },
});
