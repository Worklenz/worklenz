import { Pool } from "pg";
import FinanceOverviewController from "../../controllers/finance-overview-controller";
import FinanceReportsController from "../../controllers/finance-reports-controller";
import ProjectfinanceController from "../../controllers/project-finance-controller";
import ProjectInsightsController from "../../controllers/project-insights-controller";
import { FINANCE_IDS } from "./finance-seed";
import { IDS } from "./report-harness";
import { ReportCase } from "./report-cases";

/** Every report S13 filters, as one request each. Shared by the setting-off and setting-on suites. */
export function s13ReportCases(from: string, to: string): ReportCase[] {
  const range = { start: `${from}T00:00:00.000Z`, end: `${to}T23:59:59.999Z` };
  const all = { billable_filter: "all" };
  const archived = { archived: "false" };
  return [
    { name: "finance tasks", handler: (q, s) => ProjectfinanceController.getTasks(q, s), req: { params: { project_id: IDS.alpha }, query: { ...all, group_by: "status" } } },
    { name: "finance billable tasks", handler: (q, s) => ProjectfinanceController.getTasks(q, s), req: { params: { project_id: IDS.alpha } } },
    { name: "finance subtasks", handler: (q, s) => ProjectfinanceController.getSubTasks(q, s), req: { params: { project_id: IDS.alpha, parent_task_id: FINANCE_IDS.parentTask }, query: { ...all } } },
    { name: "finance task breakdown", handler: (q, s) => ProjectfinanceController.getTaskBreakdown(q, s), req: { params: { id: IDS.billableTask } } },
    { name: "finance export", handler: (q, s) => ProjectfinanceController.exportFinanceData(q, s), req: { params: { project_id: IDS.alpha }, query: { ...all } } },
    { name: "portfolio finance", handler: (q, s) => FinanceOverviewController.getPortfolioFinance(q, s), req: {} },
    { name: "portfolio finance export", handler: (q, s) => FinanceOverviewController.exportPortfolioFinance(q, s), req: {} },
    { name: "budgets", handler: (q, s) => FinanceReportsController.getBudgets(q, s), req: {} },
    { name: "billable time", handler: (q, s) => FinanceReportsController.getBillableTime(q, s), req: { query: { ...range } } },
    { name: "utilization", handler: (q, s) => FinanceReportsController.getUtilization(q, s), req: { query: { ...range } } },
    { name: "profitability", handler: (q, s) => FinanceReportsController.getProfitability(q, s), req: {} },
    { name: "forecasts", handler: (q, s) => FinanceReportsController.getForecasts(q, s), req: {} },
    { name: "insights overview", handler: (q, s) => ProjectInsightsController.getById(q, s), req: { params: { id: IDS.alpha }, query: { ...archived } } },
    { name: "insights member tasks", handler: (q, s) => ProjectInsightsController.getTasksByProjectMember(q, s), req: { body: { project_id: IDS.alpha, member_id: IDS.annMember, archived: false } } },
    { name: "insights deadline", handler: (q, s) => ProjectInsightsController.getProjectDeadlineStats(q, s), req: { params: { id: IDS.alpha }, query: { ...archived } } },
    { name: "insights overlogged tasks", handler: (q, s) => ProjectInsightsController.getOverloggedTasksByProject(q, s), req: { params: { id: IDS.alpha }, query: { ...archived } } },
  ];
}

/** The six SQL functions that take `_excluded_log_ids`, called the way they were called before it. */
export const SQL_FUNCTION_CALLS: Array<{ name: string; params: unknown[] }> = [
  { name: "get_project_overview_data", params: [IDS.alpha, false] },
  { name: "get_project_deadline_tasks", params: [IDS.alpha, false] },
  { name: "get_tasks_by_project_member", params: [IDS.alpha, IDS.annMember, false] },
  { name: "get_reporting_members_stats", params: [IDS.annMember, false, IDS.owner] },
  { name: "get_reporting_member_recently_logged_tasks", params: [IDS.annMember, IDS.owner, false] },
  { name: "get_reporting_projects_stats", params: [IDS.owner, false] },
];

export async function callSqlFunction(pool: Pool, name: string, params: unknown[]): Promise<unknown> {
  const placeholders = params.map((_, index) => `$${index + 1}`).join(", ");
  const result = await pool.query(`SELECT ${name}(${placeholders}) AS result`, params);
  return result.rows[0].result;
}

const FIXTURE_ID = /^00000000-0000-4000-8000-/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_DATE = /\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}(:\d{2})?)?)?(_\d{2}-\d{2}-\d{2})?/g;
const MONTHS = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const LONG_DATE = new RegExp(`${MONTHS} \\d{2}, \\d{4}`, "g");

/**
 * Removes what differs between databases and days: generated ids, today's date, the current month
 * and the row timestamps. Dates of the fixed fixtures (March 2026) stay.
 */
export function steady(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value ?? null, (key, item) => {
      if (key === "month_key" || key === "month_label" || key === "month_start") return "<month>";
      if (key === "updated_at") return "<volatile>";
      if (typeof item !== "string") return item;
      return item
        .replace(UUID, id => (FIXTURE_ID.test(id) ? id : "<uuid>"))
        .replace(ISO_DATE, date => (date.startsWith("2026-03") ? date : "<date>"))
        .replace(LONG_DATE, "<today>");
    })
  );
}
