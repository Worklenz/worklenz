import ReportingAllocationController from "../../controllers/reporting/reporting-allocation-controller";
import ReportingTimeLogsController from "../../controllers/reporting/reporting-time-logs-controller";
import ReportingProjectsController from "../../controllers/reporting/projects/reporting-projects-controller";
import ReportingProjectsExportController from "../../controllers/reporting/projects/reporting-projects-export-controller";
import ReportingOverviewExportController from "../../controllers/reporting/overview/reporting-overview-export-controller";
import TeamLeadReportsController from "../../controllers/team-lead-reports-controller";
import { IDS } from "./report-harness";

/** Every report S12 filters, as one request each. Shared by the setting-off and setting-on suites. */
export interface ReportCase {
  name: string;
  handler: (req: any, res: any) => Promise<unknown>;
  req: { body?: Record<string, unknown>; query?: Record<string, unknown>; params?: Record<string, unknown> };
  /** Who asks. Defaults to the owner. */
  as?: "lead";
}

export const sessionOf = (who: "owner" | "lead") => ({
  id: IDS[who],
  team_id: IDS.team,
  organization_id: IDS.org,
  team_member_id: who === "owner" ? IDS.ownerMember : IDS.leadMember,
  owner: who === "owner",
  is_admin: false,
  subscription_type: "PADDLE",
  plan_name: "Business Plan",
});

export function reportCases(from: string, to: string): ReportCase[] {
  const range = [from, to];
  const custom = { duration: "", date_range: range };
  const teams = [IDS.team];
  const projects = [IDS.alpha, IDS.beta];
  const members = [IDS.ownerMember, IDS.leadMember, IDS.annMember, IDS.bobMember];
  const logs = { date_from: from, date_to: to };
  const sheets = { ...custom, teams, projects, categories: [], noCategory: true, billable: { billable: true, nonBillable: true } };
  const exportQuery = {
    teams: IDS.team, projects: projects.join(","), duration: "", date_range: range.join(","),
    billable: "true", nonBillable: "true",
  };
  const lead = { startDate: from, endDate: to };

  return [
    { name: "time logs rows", handler: (q, s) => ReportingTimeLogsController.getTimeLogs(q, s), req: { body: { ...logs } } },
    { name: "time logs by task", handler: (q, s) => ReportingTimeLogsController.getTimeLogs(q, s), req: { body: { ...logs, view: "task" } } },
    { name: "time logs changes", handler: (q, s) => ReportingTimeLogsController.getTimeLogChanges(q, s), req: { body: { ...logs, changes_since: "10:10:" } } },
    ...["member", "project", "client"].map(group => ({
      name: `time logs grouped by ${group}`,
      handler: (q: any, s: any) => ReportingTimeLogsController.getTimeLogGroups(q, s),
      req: { body: { ...logs, group_by: group } },
    })),
    { name: "time logs export csv", handler: (q, s) => ReportingTimeLogsController.exportTimeLogs(q, s), req: { query: { ...logs, format: "csv" } } },
    { name: "time logs export xlsx", handler: (q, s) => ReportingTimeLogsController.exportTimeLogs(q, s), req: { query: { ...logs, format: "xlsx" } } },
    { name: "time logs grouped export csv", handler: (q, s) => ReportingTimeLogsController.exportTimeLogs(q, s), req: { query: { ...logs, format: "csv", group_by: "member" } } },
    { name: "time logs grouped export xlsx", handler: (q, s) => ReportingTimeLogsController.exportTimeLogs(q, s), req: { query: { ...logs, format: "xlsx", group_by: "project" } } },
    { name: "timesheet overview", handler: (q, s) => ReportingAllocationController.getAllocation(q, s), req: { body: { ...sheets } } },
    { name: "timesheet overview export", handler: (q, s) => ReportingAllocationController.export(q, s), req: { query: exportQuery } },
    { name: "projects time", handler: (q, s) => ReportingAllocationController.getProjectTimeSheets(q, s), req: { body: { ...sheets } } },
    { name: "members time", handler: (q, s) => ReportingAllocationController.getMemberTimeSheets(q, s), req: { body: { ...sheets, members } } },
    { name: "members time with changes", handler: (q, s) => ReportingAllocationController.getMemberTimeSheets(q, s), req: { body: { ...sheets, members, changes_since: "10:10:" } } },
    { name: "estimated vs actual", handler: (q, s) => ReportingAllocationController.getEstimatedVsActual(q, s), req: { body: { ...sheets, type: "WORKING_DAYS" } } },
    { name: "project time logs", handler: (q, s) => ReportingProjectsController.getProjectTimeLogs(q, s), req: { body: { ...custom, id: IDS.alpha } } },
    { name: "project time logs export", handler: (q, s) => ReportingProjectsExportController.exportProjectTimeLogs(q, s), req: { query: { id: IDS.alpha, project_name: "Alpha", duration: "", date_range: range.join(",") } } },
    { name: "overview projects export", handler: (q, s) => ReportingOverviewExportController.getProjectsByTeamOrMember(q, s), req: { query: { team_id: IDS.team, team_name: "Design" } } },
    { name: "team lead summary", as: "lead", handler: (q, s) => TeamLeadReportsController.getTeamTimeLogsSummary(q, s), req: { query: lead } },
    { name: "team lead member logs", as: "lead", handler: (q, s) => TeamLeadReportsController.getMemberDetailedTimeLogs(q, s), req: { query: lead, params: { memberId: IDS.annMember } } },
    { name: "team lead performance", as: "lead", handler: (q, s) => TeamLeadReportsController.getTeamPerformanceStats(q, s), req: { query: lead } },
  ];
}
