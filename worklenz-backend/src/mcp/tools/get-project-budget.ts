import { z } from "zod";
import { ApiError } from "../api-client";
import { PlanRequiredError } from "./runner";
import { defineTool, ToolInputError } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLAN_REQUIRED_MESSAGE_RE = /business plan|requires a \w+ plan|plan_required/i;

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
  total_actual?: number | string | null;
  actual_cost?: number | string | null;
  estimated_cost?: number | string | null;
  total_time_logged_seconds?: number | string | null;
  logged_seconds?: number | string | null;
  estimated_seconds?: number | string | null;
}

interface IFinanceGroup {
  tasks?: IFinanceTask[];
}

interface IFinanceResult {
  groups?: IFinanceGroup[];
  data?: IFinanceTask[];
}

const sumField = (rows: IFinanceTask[], ...fields: Array<keyof IFinanceTask>): number =>
  rows.reduce((acc, r) => {
    for (const f of fields) {
      if (r[f] !== undefined && r[f] !== null) return acc + (Number(r[f]) || 0);
    }
    return acc;
  }, 0);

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
  run: async ({ api, auth }, args) => {
    if (auth.planTier === "free" || auth.planTier === "pro") {
      throw new PlanRequiredError("Project budgets and finance data require a Business plan.");
    }

    const { project_id } = args;
    if (!UUID_RE.test(project_id)) throw new ToolInputError("project_id must be a valid UUID.");

    const detail = await api.get<IProjectDetail>(`/api/v1/projects/${project_id}`);
    if (!detail) throw new ToolInputError("Project not found, or you don't have access to it.");

    let finance: { actual_cost: number; estimated_cost: number; logged_hours: number; estimated_hours: number } | null = null;
    try {
      const result = await api.get<IFinanceResult | IFinanceTask[]>(`/api/v1/project-finance/project/${project_id}/tasks`, {
        billable_filter: "all",
      });
      const rows: IFinanceTask[] = Array.isArray(result)
        ? result
        : Array.isArray(result?.groups)
          ? result.groups.flatMap((g) => g.tasks ?? [])
          : result?.data ?? [];
      if (rows.length) {
        finance = {
          actual_cost:      Math.round(sumField(rows, "total_actual", "actual_cost") * 100) / 100,
          estimated_cost:   Math.round(sumField(rows, "estimated_cost") * 100) / 100,
          logged_hours:     Math.round((sumField(rows, "total_time_logged_seconds", "logged_seconds") / 3600) * 100) / 100,
          estimated_hours:  Math.round((sumField(rows, "estimated_seconds") / 3600) * 100) / 100,
        };
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && PLAN_REQUIRED_MESSAGE_RE.test(err.message)) {
        throw new PlanRequiredError(err.message);
      }
      if (!(err instanceof ApiError) || (err.status !== 403 && err.status !== 404)) throw err;
      // Finance module not accessible (e.g. missing project finance role on a Business plan) — continue with plan-level data only.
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
