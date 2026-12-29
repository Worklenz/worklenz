import moment from "moment-timezone";
import db from "../../config/db";
import HandleExceptions from "../../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import { getColor, int, log_error } from "../../shared/utils";
import ReportingControllerBase from "./reporting-controller-base";
import { buildTimezoneDateRangeClause, pinReportingPeriod, readQueryDateRange, reportingExportDate, reportingPeriodLabel, resolveReportingDateRange, validateReportingRequestShape } from "./reporting-date-range";
import { billableClause, includeArchivedProjects, SqlParams } from "./reporting-rules";
import {
  CapacityCount, capacityThroughDate, countCapacity, DEFAULT_UTILIZATION_THRESHOLDS,
  capacityState, loadTeamCapacityConfig, loadTimeOff, UtilizationState, UtilizationThresholds,
} from "./reporting-capacity";
import { changedSince, parseSnapshot, removedSince } from "./reporting-change-tracking";
import { DATE_RANGES } from "../../shared/constants";
import Excel from "exceljs";
import { SqlHelper } from "../../shared/sql-helpers";
import {
  countedFilter,
  pendingFilter,
  reportResponse,
  resolveReportApproval,
} from "../../services/timesheets/approved-time.service";
import { APPROVED_ONLY_LABEL, ApprovedTimeFilter, approvedTimeSql } from "../../shared/approved-time-filter";

enum IToggleOptions {
  'WORKING_DAYS' = 'WORKING_DAYS', 'MAN_DAYS' = 'MAN_DAYS'
}

interface IPersonCapacity {
  team_member_id: string; user_id: string; team_id: string; team_name: string; email: string; name: string;
  color_code: string; deactivated: boolean; logged_time: number; logged_to_date: number; changed_ids: string[]; removed_ids: string[];
  value: number; utilized_hours: string; total_working_hours: number; full_period_working_hours: number;
  over_under_utilized_hours: string; utilization_percent: string; utilization_state: UtilizationState;
  thresholds: UtilizationThresholds; hours_per_day: number; count: CapacityCount;
}

export default class ReportingAllocationController extends ReportingControllerBase {
  public static async getTimeLoggedByProjects(projects: string[], users: string[], key: string, dateRange: string[], archived = true, user_id = "", billable: { billable: boolean; nonBillable: boolean }, throwOnError = false, timezone = "UTC", approved: ApprovedTimeFilter | null = null): Promise<any> {
    try {
      // Use SqlHelper.buildInClause for safe IN clauses
      // Start from $2 because $1 is used for 'archived' parameter in subqueries
      const { clause: projectIdsClause, params: projectIdsParams } = SqlHelper.buildInClause(projects, 2);

      // For getTotalTimeLogsByUser: duration comes after projectIds, then userIds
      const { clause: durationClauseForUser, params: durationParamsForUser } = this.getDateRangeClause(key || DATE_RANGES.LAST_WEEK, dateRange, 2 + projectIdsParams.length, timezone);
      const { clause: userIdsClauseForUser, params: userIdsParamsForUser } = SqlHelper.buildInClause(users, 2 + projectIdsParams.length + durationParamsForUser.length);

      // For getTotalTimeLogsByProject: duration comes after projectIds, then userIds
      const { clause: durationClauseForProject, params: durationParamsForProject } = this.getDateRangeClause(key || DATE_RANGES.LAST_WEEK, dateRange, 2 + projectIdsParams.length, timezone);
      const { clause: userIdsClauseForProject, params: userIdsParamsForProject } = SqlHelper.buildInClause(users, 2 + projectIdsParams.length + durationParamsForProject.length);

      let paramOffset = 2 + projectIdsParams.length + userIdsParamsForProject.length + durationParamsForProject.length;

      let archivedClause = "";
      let archivedParams: any[] = [];
      if (!archived) {
        archivedClause = `AND projects.id NOT IN (SELECT project_id FROM archived_projects WHERE project_id = projects.id AND user_id = $${Number(paramOffset)})`;
        archivedParams = [user_id];
      }

      const billableQuery = this.buildBillableQuery(billable);

      const projectTimeLogs = await this.getTotalTimeLogsByProject(archived, durationClauseForProject, projectIdsClause, userIdsClauseForProject, archivedClause, billableQuery, projectIdsParams, durationParamsForProject, userIdsParamsForProject, archivedParams, throwOnError, approved);
      const userTimeLogs = await this.getTotalTimeLogsByUser(archived, durationClauseForUser, projectIdsClause, userIdsClauseForUser, archivedClause, billableQuery, projectIdsParams, durationParamsForUser, userIdsParamsForUser, archivedParams, throwOnError, approved);

      // The same per-member sum over what is still waiting, within the same projects, members and dates.
      let pendingSeconds = 0;
      if (approved) {
        const waiting = await this.getTotalTimeLogsByUser(archived, durationClauseForUser, projectIdsClause, userIdsClauseForUser, archivedClause, billableQuery, projectIdsParams, durationParamsForUser, userIdsParamsForUser, archivedParams, throwOnError, { ...approved, mode: "pending" });
        pendingSeconds = waiting.reduce((total: number, row: any) => total + Number(row.time_logged), 0);
      }

      const format = (seconds: number) => {
        if (seconds === 0) return "-";
        const duration = moment.duration(seconds, "seconds");
        const formattedDuration = `${~~(duration.asHours())}h ${duration.minutes()}m ${duration.seconds()}s`;
        return formattedDuration;
      };

      let totalProjectsTime = 0;
      let totalUsersTime = 0;

      for (const project of projectTimeLogs) {
        if (project.all_tasks_count > 0) {
          project.progress = Math.round((project.completed_tasks_count / project.all_tasks_count) * 100);
        } else {
          project.progress = 0;
        }

        let total = 0;
        for (const log of project.time_logs) {
          total += log.time_logged;
          log.time_logged = format(log.time_logged);
        }
        project.totalProjectsTime = totalProjectsTime + total;
        project.total = format(total);
      }

      for (const log of userTimeLogs) {
        log.totalUsersTime = totalUsersTime + parseInt(log.time_logged)
        log.time_logged = format(parseInt(log.time_logged));
      }

      return { projectTimeLogs, userTimeLogs, pendingSeconds };
    } catch (error) {
      if (throwOnError) throw error;
      log_error(error);
    }
    return [];
  }

  private static async getTotalTimeLogsByProject(archived: boolean, durationClause: string, projectIdsClause: string, userIdsClause: string, archivedClause: string, billableQuery: string, projectIdsParams: any[], durationParams: any[], userIdsParams: any[], archivedParams: any[], throwOnError = false, approved: ApprovedTimeFilter | null = null) {
    try {
      const values = [archived, ...projectIdsParams, ...durationParams, ...userIdsParams, ...archivedParams];
      const approvedClause = approvedTimeSql(approved, values, "task_work_log.user_id", "task_work_log.created_at");
      const q = `SELECT projects.name,
               projects.color_code,
               sps.name AS status_name,
               sps.color_code AS status_color_code,
               sps.icon AS status_icon,
               (SELECT COUNT(*)
                FROM tasks
                WHERE CASE WHEN ($1 IS TRUE) THEN project_id IS NOT NULL ELSE archived = FALSE END
                  AND project_id = projects.id ${billableQuery}) AS all_tasks_count,
               (SELECT COUNT(*)
                FROM tasks
                WHERE CASE WHEN ($1 IS TRUE) THEN project_id IS NOT NULL ELSE archived = FALSE END
                  AND project_id = projects.id ${billableQuery}
                  AND status_id IN (SELECT id
                                    FROM task_statuses
                                    WHERE project_id = projects.id
                                      AND category_id IN
                                          (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE))) AS completed_tasks_count,
               (
                 SELECT COALESCE(JSON_AGG(r), '[]'::JSON)
                 FROM (
                        SELECT name,
                               (SELECT COALESCE(SUM(time_spent), 0)
                                FROM task_work_log
                                       LEFT JOIN tasks ON task_work_log.task_id = tasks.id
                                WHERE user_id = users.id
                                  AND tasks.project_id = projects.id
                                  ${billableQuery}
                                  ${durationClause}${approvedClause}) AS time_logged
                        FROM users
                        WHERE id IN (${userIdsClause})
                        ORDER BY name
                      ) r
               ) AS time_logs
            FROM projects
                LEFT JOIN sys_project_statuses sps ON projects.status_id = sps.id
            WHERE projects.id IN (${projectIdsClause}) ${archivedClause};`;

      const result = await db.query(q, values);
      return result.rows;
    } catch (error) {
      if (throwOnError) throw error;
      log_error(error);
      return [];
    }
  }

  private static async getTotalTimeLogsByUser(archived: boolean, durationClause: string, projectIdsClause: string, userIdsClause: string, archivedClause: string, billableQuery: string, projectIdsParams: any[], durationParams: any[], userIdsParams: any[], archivedParams: any[], throwOnError = false, approved: ApprovedTimeFilter | null = null) {
    try {
      const values = [archived, ...projectIdsParams, ...durationParams, ...userIdsParams, ...archivedParams];
      const approvedClause = approvedTimeSql(approved, values, "task_work_log.user_id", "task_work_log.created_at");
      const q = `(SELECT id,
                    (SELECT COALESCE(SUM(time_spent), 0)
                    FROM task_work_log
                            LEFT JOIN tasks ON task_work_log.task_id = tasks.id
                    WHERE user_id = users.id
                    AND $1::BOOLEAN IS NOT NULL
                    AND tasks.project_id IN (SELECT projects.id FROM projects WHERE projects.id IN (${projectIdsClause}) ${archivedClause})
                    ${billableQuery}
                    ${durationClause}${approvedClause}) AS time_logged
                    FROM users
                    WHERE id IN (${userIdsClause})
                    ORDER BY name);`;
      const result = await db.query(q, values);
      return result.rows;
    } catch (error) {
      if (throwOnError) throw error;
      log_error(error);
      return [];
    }
  }

  public static async getUserIds(teamIds: string[], throwOnError = false) {
    try {
      // Use SqlHelper.buildInClause for safe IN clause
      const { clause: teamIdsClause, params: teamIdsParams } = SqlHelper.buildInClause(teamIds, 1);
      const q = `SELECT id, (SELECT name)
               FROM users
               WHERE id IN (SELECT user_id
                            FROM team_members
                            WHERE team_id IN (${teamIdsClause}))
               GROUP BY id
               ORDER BY name`;
      const result = await db.query(q, teamIdsParams);
      return result.rows;
    } catch (error) {
      if (throwOnError) throw error;
      log_error(error);
      return [];
    }
  }

  @HandleExceptions()
  public static async getAllocation(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const teams = (req.body.teams || []) as string[]; // ids
    const billable = req.body.billable;

    // Pass array directly instead of concatenated string
    const projectIds = (req.body.projects || []) as string[];

    if (!teams.length || !projectIds.length)
      return res.status(200).send(new ServerResponse(true, { users: [], projects: [] }));

    const users = await this.getUserIds(teams);
    const userIds = users.map((u: any) => u.id);

    const userTimezone = req.user?.id ? await this.getUserTimezone(req.user.id) : "UTC";
    const approval = await resolveReportApproval(req);
    const { projectTimeLogs, userTimeLogs, pendingSeconds } = await this.getTimeLoggedByProjects(projectIds, userIds, req.body.duration, req.body.date_range, includeArchivedProjects(req.query.archived), req.user?.id, billable, false, userTimezone, countedFilter(approval));

    for (const [i, user] of users.entries()) {
      user.total_time = userTimeLogs[i].time_logged;
    }

    return res.status(200).send(reportResponse({ users, projects: projectTimeLogs }, approval, pendingSeconds));
  }

  @HandleExceptions()
  public static async export(req: IWorkLenzRequest, res: IWorkLenzResponse) {
    const teams = (req.query.teams as string)?.split(",").filter(t => t.trim());
    // Use parameterized queries
    const billable = req.body.billable ? req.body.billable : { billable: req.query.billable === "true", nonBillable: req.query.nonBillable === "true" };

    const projectIds = (req.query.projects as string)?.split(",").filter(p => p.trim());

    const duration = req.query.duration;

    const { dateRange, error: rangeError } = readQueryDateRange(req.query.date_range);
    if (rangeError) {
      return res.status(400).send(new ServerResponse(false, null, rangeError));
    }

    const userTimezone = req.user?.id ? await this.getUserTimezone(req.user.id) : "UTC";
    const periodKey = (duration as string) || DATE_RANGES.LAST_WEEK;
    const period = pinReportingPeriod(periodKey, dateRange, userTimezone);
    const { from: start, to: end } = reportingPeriodLabel(periodKey, period, userTimezone);

    const users = await this.getUserIds(teams);
    const userIds = users.map((u: any) => u.id);

    const approval = await resolveReportApproval(req);
    const label = approval.scope ? APPROVED_ONLY_LABEL : "";
    const { projectTimeLogs, userTimeLogs } = await this.getTimeLoggedByProjects(projectIds, userIds, periodKey, period, includeArchivedProjects(req.query.include_archived), req.user?.id, billable, false, userTimezone, countedFilter(approval));

    for (const [i, user] of users.entries()) {
      user.total_time = userTimeLogs[i].time_logged;
    }

    // excel file
    const exportDate = reportingExportDate(userTimezone);
    const fileName = `Reporting Time Sheet - ${exportDate}${label ? ` - ${label}` : ""}`;
    const workbook = new Excel.Workbook();

    const sheet = workbook.addWorksheet("Reporting Time Sheet");

    sheet.columns = [
      { header: "Project", key: "project", width: 25 },
      { header: "Logged Time", key: "logged_time", width: 20 },
      { header: "Total", key: "total", width: 25 },
    ];

    sheet.getCell("A1").value = label ? `${label} - Reporting Time Sheet` : `Reporting Time Sheet`;
    sheet.mergeCells("A1:G1");
    sheet.getCell("A1").alignment = { horizontal: "center" };
    sheet.getCell("A1").style.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "D9D9D9" } };
    sheet.getCell("A1").font = { size: 16 };

    sheet.getCell("A2").value = `Exported on : ${exportDate}`;
    sheet.mergeCells("A2:G2");
    sheet.getCell("A2").alignment = { horizontal: "center" };
    sheet.getCell("A2").style.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "F2F2F2" } };
    sheet.getCell("A2").font = { size: 12 };

    // set duration
    sheet.getCell("A3").value = `From : ${start} To : ${end}`;
    sheet.mergeCells("A3:D3");

    let totalProjectTime = 0;
    let totalMemberTime = 0;

    if (projectTimeLogs.length > 0) {
      const rowTop = sheet.getRow(5);
      rowTop.getCell(1).value = "";

      users.forEach((user: { id: string, name: string, total_time: string }, index: any) => {
        rowTop.getCell(index + 2).value = user.name;
      });

      rowTop.getCell(users.length + 2).value = "Total";

      rowTop.font = {
        bold: true
      };

      for (const project of projectTimeLogs) {

        const rowValues = [];
        rowValues[1] = project.name;
        project.time_logs.forEach((log: any, index: any) => {
          rowValues[index + 2] = log.time_logged === "0h 0m 0s" ? "-" : log.time_logged;
        });
        rowValues[project.time_logs.length + 2] = project.total;
        sheet.addRow(rowValues);

        const { lastRow } = sheet;
        if (lastRow) {
          const totalCell = lastRow.getCell(project.time_logs.length + 2);
          totalCell.style.font = { bold: true };
        }
        totalProjectTime = totalProjectTime + project.totalProjectsTime
      }

      const rowBottom = sheet.getRow(projectTimeLogs.length + 6);
      rowBottom.getCell(1).value = "Total";
      rowBottom.getCell(1).style.font = { bold: true };
      userTimeLogs.forEach((log: { id: string, time_logged: string, totalUsersTime: number }, index: any) => {
        totalMemberTime = totalMemberTime + log.totalUsersTime
        rowBottom.getCell(index + 2).value = log.time_logged;
      });
      rowBottom.font = {
        bold: true
      };

    }

    const format = (seconds: number) => {
      if (seconds === 0) return "-";
      const duration = moment.duration(seconds, "seconds");
      const formattedDuration = `${~~(duration.asHours())}h ${duration.minutes()}m ${duration.seconds()}s`;
      return formattedDuration;
    };

    const projectTotalTimeRow = sheet.getRow(projectTimeLogs.length + 8);
    projectTotalTimeRow.getCell(1).value = "Total logged time of Projects"
    projectTotalTimeRow.getCell(2).value = `${format(totalProjectTime)}`
    projectTotalTimeRow.getCell(1).style.font = { bold: true };
    projectTotalTimeRow.getCell(2).style.font = { bold: true };

    const membersTotalTimeRow = sheet.getRow(projectTimeLogs.length + 9);
    membersTotalTimeRow.getCell(1).value = "Total logged time of Members"
    membersTotalTimeRow.getCell(2).value = `${format(totalMemberTime)}`
    membersTotalTimeRow.getCell(1).style.font = { bold: true };
    membersTotalTimeRow.getCell(2).style.font = { bold: true };

    res.setHeader("Content-Type", "application/vnd.openxmlformats");
    res.setHeader("Content-Disposition", `attachment; filename=${fileName}.xlsx`);

    await workbook.xlsx.write(res)
      .then(() => {
        res.end();
      });

  }


  @HandleExceptions()
  public static async getProjectTimeSheets(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const validationError = validateReportingRequestShape(req.body);
    if (validationError) {
      return res.status(400).send(new ServerResponse(false, null, validationError));
    }

    const archived = includeArchivedProjects(req.query.archived);

    const teams = (req.body.teams || []) as string[]; // ids
    const projects = (req.body.projects || []) as string[];
    const categories = (req.body.categories || []) as string[];
    const noCategory = req.body.noCategory ?? false;
    const billable = req.body.billable;

    // Early return if no teams or projects
    if (!teams.length || !projects.length) {
      return res.status(200).send(new ServerResponse(true, []));
    }

    // Use parameterized queries
    // Note: teams are not used in the query, so we start project IDs at $1
    const { clause: projectIdsClause, params: projectIdsParams } = SqlHelper.buildInClause(projects, 1);
    let paramOffset = projectIdsParams.length + 1;

    const { duration, date_range } = req.body;
    const userTimezone = req.user?.id ? await this.getUserTimezone(req.user.id) : "UTC";

    const { clause: durationClause, params: durationParams } = this.getDateRangeClause(duration || DATE_RANGES.LAST_WEEK, date_range, paramOffset, userTimezone);
    paramOffset += durationParams.length;

    const { clause: archivedClause, params: archivedParams } = await this.getArchivedProjectsClause(archived, req.user?.id || "", "p.id", paramOffset);
    paramOffset += archivedParams.length;

    const billableQuery = this.buildBillableQuery(billable);

    // Prepare projects filter with UUID casting
    let projectsFilter = "";
    if (projects.length > 0) {
      // Cast each parameter to UUID to help PostgreSQL determine the type
      const castedProjectIdsClause = projectIdsClause.split(", ").map(param => `${param}::uuid`).join(", ");
      projectsFilter = `p.id IN (${castedProjectIdsClause})`;
    } else {
      // If no projects are selected, don't show any data
      projectsFilter = `1=0`; // This will match no rows
    }

    // Prepare categories filter - updated logic with UUID casting
    let categoriesFilter = "";
    let categoryParams: any[] = [];
    if (categories.length > 0 && noCategory) {
      // Both specific categories and "No Category" are selected
      const { clause: categoryIdsClause, params: catParams } = SqlHelper.buildInClause(categories, paramOffset);
      // Cast each parameter to UUID
      const castedCategoryIdsClause = categoryIdsClause.split(", ").map(param => `${param}::uuid`).join(", ");
      categoriesFilter = `AND (p.category_id IS NULL OR p.category_id IN (${castedCategoryIdsClause}))`;
      categoryParams = catParams;
    } else if (categories.length === 0 && noCategory) {
      // Only "No Category" is selected
      categoriesFilter = `AND p.category_id IS NULL`;
    } else if (categories.length > 0 && !noCategory) {
      // Only specific categories are selected
      const { clause: categoryIdsClause, params: catParams } = SqlHelper.buildInClause(categories, paramOffset);
      // Cast each parameter to UUID
      const castedCategoryIdsClause = categoryIdsClause.split(", ").map(param => `${param}::uuid`).join(", ");
      categoriesFilter = `AND p.category_id IN (${castedCategoryIdsClause})`;
      categoryParams = catParams;
    } else {
      // categories.length === 0 && !noCategory - no categories selected, show nothing
      categoriesFilter = `AND 1=0`; // This will match no rows
    }

    const approval = await resolveReportApproval(req);
    const values = [...projectIdsParams, ...durationParams, ...archivedParams, ...categoryParams];
    const onlyWhen = (filter: ApprovedTimeFilter | null) =>
      filter ? `${approvedTimeSql(filter, values, "task_work_log.user_id", "task_work_log.created_at", " FILTER (WHERE ")})` : "";
    const counted = onlyWhen(countedFilter(approval));
    const waiting = pendingFilter(approval);
    const pendingColumn = waiting
      ? `
            COALESCE(SUM(task_work_log.time_spent)${onlyWhen(waiting)}, 0) AS pending_time,`
      : "";

    const q = `
        SELECT p.id,
            p.name,
            COALESCE(SUM(task_work_log.time_spent)${counted}, 0) AS logged_time,${pendingColumn}
            COALESCE((SELECT SUM(t.total_minutes) FROM tasks t WHERE t.project_id = p.id), 0) AS estimated,
            p.color_code
        FROM projects p
                LEFT JOIN tasks ON tasks.project_id = p.id
                LEFT JOIN task_work_log ON task_work_log.task_id = tasks.id
        WHERE ${projectsFilter} ${durationClause} ${archivedClause} ${categoriesFilter} ${billableQuery}
        GROUP BY p.id, p.name, p.color_code
        ORDER BY logged_time DESC;`;

    const result = await db.query(q, values);

    const utilization = (req.body.utilization || []) as string[];

    const data = [];
    let pendingSeconds = 0;

    for (const project of result.rows) {
      pendingSeconds += Number(project.pending_time ?? 0);
      delete project.pending_time;
      project.value = project.logged_time ? parseFloat(moment.duration(project.logged_time, "seconds").asHours().toFixed(2)) : 0;
      project.estimated_value = project.estimated ? parseFloat(moment.duration(project.estimated, "minutes").asHours().toFixed(2)) : 0;

      if (project.value > 0) {
        data.push(project);
      }

    }

    return res.status(200).send(reportResponse(data, approval, pendingSeconds));
  }

  @HandleExceptions()
  public static async getMemberTimeSheets(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const validationError = validateReportingRequestShape(req.body);
    if (validationError) {
      return res.status(400).send(new ServerResponse(false, null, validationError));
    }
    const archived = includeArchivedProjects(req.query.archived);

    const teams = (req.body.teams || []) as string[]; // ids
    // Use parameterized queries
    const { clause: teamIdsClause, params: teamIdsParams } = SqlHelper.buildInClause(teams, 1);

    const projects = (req.body.projects || []) as string[];
    const categories = (req.body.categories || []) as string[];
    const noCategory = req.body.noCategory || false;
    const billable = req.body.billable;

    if (!teams.length)
      return res.status(200).send(new ServerResponse(true, { filteredRows: [], totals: { total_time_logs: "0", total_estimated_hours: "0", total_utilization: "0" } }));

    const { duration, date_range } = req.body;

    const timezone = await this.getUserTimezone(req.user?.id || "");
    const tz = moment.tz.zone(timezone) ? timezone : "UTC";
    const today = moment.tz(tz).format("YYYY-MM-DD");
    const periodKey = duration || DATE_RANGES.LAST_WEEK;
    const isAllTime = periodKey === DATE_RANGES.ALL_TIME && !(date_range && date_range.length === 2);

    let range = resolveReportingDateRange(periodKey, date_range, tz);
    if (!range && isAllTime) {
      // Capacity for "all time" starts when the earliest selected project did. Time
      // counted from before that moves the start back once the logs are read.
      const scope = projects.length > 0
        ? { column: "id", values: projects }
        : { column: "team_id", values: teams };
      const minDateResult = await db.query(
        `SELECT TO_CHAR(MIN(COALESCE(p.start_date, p.created_at) AT TIME ZONE $2::text), 'YYYY-MM-DD') AS min_date
           FROM projects p
          WHERE p.${scope.column} = ANY($1::uuid[])`,
        [scope.values, tz]
      );
      range = { from: minDateResult.rows[0]?.min_date || today, to: today };
    }
    if (!range) range = resolveReportingDateRange(DATE_RANGES.LAST_WEEK, null, tz)!;
    // Utilization compares time and capacity up to this day; null for a future period.
    let capacityThrough = capacityThroughDate(range.from, range.to, today);

    const billableQuery = billableClause(billable, 't');
    const members = (req.body.members || []) as string[];
    const practiceIds = (req.body.practice_ids || []) as string[];
    const departmentIds = (req.body.department_ids || []) as string[];

    // Build all filters in the order they appear in the query to ensure parameter positions match
    // Query parameter order: teams (main WHERE), dates (subquery), projects (subquery), categories (subquery), archived (subquery), practices (main WHERE), departments (main WHERE), members (main WHERE)

    let paramOffsetForFilters = teamIdsParams.length + 1;

    // 1. Duration filter (appears first in subquery)
    const { clause: customDurationClause, params: customDurationParams } = buildTimezoneDateRangeClause(
      "twl.created_at",
      periodKey,
      isAllTime ? null : [range.from, range.to],
      tz,
      paramOffsetForFilters
    );
    paramOffsetForFilters += customDurationParams.length;

    // 2. Projects filter (appears second in subquery) - Build clause NOW with correct offset
    let conditionalProjectsFilter = "";
    let conditionalProjectParams: any[] = [];
    if (projects.length > 0) {
      const { clause: projectIdsClause, params: projectIdsParams } = SqlHelper.buildInClause(projects, paramOffsetForFilters);
      conditionalProjectsFilter = `AND p.id IN (${projectIdsClause})`;
      conditionalProjectParams = projectIdsParams;
      paramOffsetForFilters += projectIdsParams.length;
    }

    // 3. Categories filter (appears third in subquery)
    let conditionalCategoriesFilter = "";
    let conditionalCategoryParams: any[] = [];
    if (categories.length > 0 && noCategory) {
      const { clause: categoryIdsClause, params: catParams } = SqlHelper.buildInClause(categories, paramOffsetForFilters);
      conditionalCategoriesFilter = `AND (p.category_id IS NULL OR p.category_id IN (${categoryIdsClause}))`;
      conditionalCategoryParams = catParams;
      paramOffsetForFilters += catParams.length;
    } else if (categories.length === 0 && noCategory) {
      conditionalCategoriesFilter = `AND p.category_id IS NULL`;
    } else if (categories.length > 0 && !noCategory) {
      const { clause: categoryIdsClause, params: catParams } = SqlHelper.buildInClause(categories, paramOffsetForFilters);
      conditionalCategoriesFilter = `AND p.category_id IN (${categoryIdsClause})`;
      conditionalCategoryParams = catParams;
      paramOffsetForFilters += catParams.length;
    }

    // 4. Archived filter (appears fourth in subquery)
    let archivedClause = "";
    let archivedParams: any[] = [];
    if (!archived) {
      archivedClause = `AND p.id NOT IN (SELECT project_id FROM archived_projects WHERE project_id = p.id AND user_id = $${Number(paramOffsetForFilters)}::uuid)`;
      archivedParams = [req.user?.id];
      paramOffsetForFilters += 1;
    }

    // 5. Practice filter (appears in the main WHERE clause after the subquery).
    // The sentinel represents members who have not been assigned a practice.
    let practicesFilter = "";
    let practiceParams: string[] = [];
    if (Array.isArray(req.body.practice_ids)) {
      const noPracticeFilterId = "__no_practice__";
      const selectedPracticeIds = practiceIds.filter(id => id !== noPracticeFilterId);
      const includeNoPractice = practiceIds.includes(noPracticeFilterId);

      if (selectedPracticeIds.length === 0 && !includeNoPractice) {
        practicesFilter = "AND FALSE";
      } else {
        let practiceCondition = "";
        if (selectedPracticeIds.length > 0) {
          const { clause, params } = SqlHelper.buildInClause(selectedPracticeIds, paramOffsetForFilters);
          practiceCondition = `tm.practice_id IN (${clause})`;
          practiceParams = params as string[];
          paramOffsetForFilters += practiceParams.length;
        }
        if (includeNoPractice) {
          practiceCondition = practiceCondition
            ? `(${practiceCondition} OR tm.practice_id IS NULL)`
            : "tm.practice_id IS NULL";
        }
        practicesFilter = `AND tmiv.team_member_id IN (SELECT tm.id FROM team_members tm WHERE ${practiceCondition})`;
      }
    }

    // 6. Department filter follows the same semantics as the practice filter.
    let departmentsFilter = "";
    let departmentParams: string[] = [];
    if (Array.isArray(req.body.department_ids)) {
      const noDepartmentFilterId = "__no_department__";
      const selectedDepartmentIds = departmentIds.filter(id => id !== noDepartmentFilterId);
      const includeNoDepartment = departmentIds.includes(noDepartmentFilterId);

      if (selectedDepartmentIds.length === 0 && !includeNoDepartment) {
        departmentsFilter = "AND FALSE";
      } else {
        let departmentCondition = "";
        if (selectedDepartmentIds.length > 0) {
          const { clause, params } = SqlHelper.buildInClause(selectedDepartmentIds, paramOffsetForFilters);
          departmentCondition = `tm.department_id IN (${clause})`;
          departmentParams = params as string[];
          paramOffsetForFilters += departmentParams.length;
        }
        if (includeNoDepartment) {
          departmentCondition = departmentCondition
            ? `(${departmentCondition} OR tm.department_id IS NULL)`
            : "tm.department_id IS NULL";
        }
        departmentsFilter = `AND tmiv.team_member_id IN (SELECT tm.id FROM team_members tm WHERE ${departmentCondition})`;
      }
    }

    // 7. Members filter (appears in the main WHERE clause after the subquery)
    let membersFilter = "";
    let memberParams: any[] = [];
    if (members.length > 0) {
      const { clause: memberIdsClause, params: memParams } = SqlHelper.buildInClause(members, paramOffsetForFilters);
      membersFilter = `AND tmiv.team_member_id IN (${memberIdsClause})`;
      memberParams = memParams;
    } else {
      membersFilter = `AND 1=0`; // No members selected = show nothing
    }

    // Check if all filters are unchecked (Clear All scenario) - return no data to avoid overwhelming UI
    const hasProjectFilter = projects.length > 0;
    const hasCategoryFilter = categories.length > 0 || noCategory;
    const hasMemberFilter = members.length > 0;
    // Note: We'll check utilization filter after the query since it's applied post-processing

    if (!hasProjectFilter && !hasCategoryFilter && !hasMemberFilter) {
      // Still need to check utilization filter, but we'll do a quick check
      const utilization = (req.body.utilization || []) as string[];
      const hasUtilizationFilter = utilization.length > 0;

      if (!hasUtilizationFilter) {
        return res.status(200).send(new ServerResponse(true, { filteredRows: [], totals: { total_time_logs: "0", total_estimated_hours: "0", total_utilization: "0" } }));
      }
    }

    const queryParams: any[] = [...teamIdsParams, ...customDurationParams, ...conditionalProjectParams, ...conditionalCategoryParams, ...archivedParams, ...practiceParams, ...departmentParams, ...memberParams];
    const extra = new SqlParams(queryParams);
    const throughIndex = extra.values.length;
    const throughParam = extra.add(capacityThrough);
    const timezoneParam = extra.add(tz);
    const changesSince = parseSnapshot(req.body.changes_since);
    const sinceParam = changesSince ? extra.add(changesSince) : "";
    const approval = await resolveReportApproval(req);
    const counted = countedFilter(approval);
    const countedLogs = approvedTimeSql(counted, extra.values, "twl.user_id", "twl.created_at");
    // What is still waiting, under the same filters, read with the rows.
    const waiting = pendingFilter(approval);
    const waitingJoin = waiting
      ? `
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(twl.time_spent), 0) AS pending_time
          FROM task_work_log twl
          LEFT JOIN tasks t ON t.id = twl.task_id
          LEFT JOIN projects p ON p.id = t.project_id
         WHERE twl.user_id = tmiv.user_id
           ${customDurationClause}
           ${conditionalProjectsFilter}
           ${conditionalCategoriesFilter}
           ${archivedClause}
           ${billableQuery}
           AND p.team_id = tmiv.team_id${approvedTimeSql(waiting, extra.values, "twl.user_id", "twl.created_at")}
      ) waiting`
      : "";
    // Cast to text[]: the driver does not parse uuid[].
    const changedIds = changesSince
      ? `ARRAY_AGG(twl.id::text) FILTER (WHERE ${changedSince("twl", sinceParam)})`
      : "NULL::text[]";
    // Entries that left a row: deleted, or moved outside its filters. Whether they left the
    // whole report is decided once every row's changes are known.
    const removedIds = changesSince
      ? `(SELECT ARRAY_AGG(DISTINCT twl.log_id::text)
            FROM task_work_log_removals twl
           CROSS JOIN LATERAL (SELECT twl.billable) t
            JOIN projects p ON p.id = twl.project_id
           WHERE twl.user_id = tmiv.user_id
             ${customDurationClause}
             ${conditionalProjectsFilter}
             ${conditionalCategoriesFilter}
             ${archivedClause}
             ${billableQuery}
             AND p.team_id = tmiv.team_id${countedLogs}
             AND ${removedSince("twl", sinceParam)})`
      : "NULL::text[]";

    // The member picker lists current members, so selecting all of them also
    // brings in deactivated members who logged time in the period.
    const memberScope = req.body.all_members_selected === true
      ? `AND (tmiv.active IS NOT TRUE OR ${membersFilter.replace(/^AND /, "")})`
      : membersFilter;

    const q = `
      SELECT
        tmiv.team_member_id,
        tmiv.user_id,
        tmiv.team_id,
        tmiv.email,
        tmiv.name,
        tmiv.active,
        logs.logged_time,
        logs.logged_to_date,
        logs.changed_ids,
        gone.removed_ids,
        logs.first_log_day,
        pg_current_snapshot()::text AS view_snapshot${waiting ? `,
        waiting.pending_time` : ""}
      FROM team_member_info_view tmiv
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(twl.time_spent), 0) AS logged_time,
               COALESCE(SUM(twl.time_spent) FILTER (
                 WHERE twl.created_at < ((${throughParam}::date + 1)::timestamp AT TIME ZONE ${timezoneParam}::text)
               ), 0) AS logged_to_date,
               ${changedIds} AS changed_ids,
               TO_CHAR(MIN(twl.created_at AT TIME ZONE ${timezoneParam}::text), 'YYYY-MM-DD') AS first_log_day
          FROM task_work_log twl
          LEFT JOIN tasks t ON t.id = twl.task_id
          LEFT JOIN projects p ON p.id = t.project_id
         WHERE twl.user_id = tmiv.user_id
           ${customDurationClause}
           ${conditionalProjectsFilter}
           ${conditionalCategoriesFilter}
           ${archivedClause}
           ${billableQuery}
           AND p.team_id = tmiv.team_id${countedLogs}
      ) logs
      CROSS JOIN LATERAL (SELECT ${removedIds} AS removed_ids) gone${waitingJoin}
      WHERE tmiv.team_id IN (${teamIdsClause})
        AND (tmiv.active IS TRUE OR logs.logged_time > 0 OR gone.removed_ids IS NOT NULL${waiting ? " OR waiting.pending_time > 0" : ""})
        ${practicesFilter}
        ${departmentsFilter}
        ${memberScope}
      ORDER BY tmiv.name, tmiv.team_member_id;`;

    let result = await db.query(q, extra.values);
    if (isAllTime) {
      // The start comes from the same read as the totals, so it covers exactly the time counted.
      const startOf = (rows: any[]) => rows.reduce(
        (from: string, row: any) => row.first_log_day && row.first_log_day < from ? row.first_log_day : from, range!.from);
      let from = startOf(result.rows);
      const through = capacityThroughDate(from, range.to, today);
      if (through !== capacityThrough) {
        // Only when every project started today: the earlier time changes which day utilization ends on.
        capacityThrough = through;
        extra.values[throughIndex] = through;
        result = await db.query(q, extra.values);
        // The start only moves earlier, so it always agrees with the day utilization now ends on.
        const reread = startOf(result.rows);
        if (reread < from) from = reread;
      }
      range = { ...range, from };
    }
    // A past member whose only entries were removed is not listed, but the removal is still reported.
    const listed = result.rows.filter(row => row.active !== false || Number(row.logged_time) > 0);
    const unlisted = result.rows.filter(row => !listed.includes(row));
    const people = await this.summarisePeople(listed, range, capacityThrough);

    const utilization = (req.body.utilization || []) as string[];
    const matching = utilization.length > 0
      ? people.filter(person => utilization.includes(person.utilization_state))
      : people;

    // Optionally exclude members with no logged time
    const filteredRows = req.body.showOnlyMembersWithTimeLogs === true
      ? matching.filter(person => person.logged_time > 0)
      : matching;

    // An entry that moved between two people in this report counts once, as changed. Someone hidden
    // for having no time left may be so precisely because their entries were removed.
    const changed = new Set(filteredRows.flatMap(person => person.changed_ids));
    const left = (ids: string[]) => ids.filter(id => !changed.has(id));
    const removed = new Set(left([
      ...matching.flatMap(person => person.removed_ids),
      ...unlisted.flatMap(row => row.removed_ids ?? []),
    ]));

    const sum = (pick: (person: IPersonCapacity) => number) =>
      filteredRows.reduce((total, person) => total + pick(person), 0);
    const totalLogged = sum(person => person.logged_time);
    const loggedToDate = sum(person => person.logged_to_date);
    const capacity = sum(person => person.total_working_hours);

    const capacityBreakdown = new Map<string, {
      team_id: string; team_name: string; member_count: number; working_days: number;
      scheduled_working_days: number; holiday_working_days: number;
      hours_per_day: number; capacity_before_time_off: number; time_off_hours: number; total_capacity: number;
    }>();
    // Each person appears under one team only, so the groups add up to the total.
    for (const person of filteredRows) {
      if (person.deactivated) continue;
      const group = capacityBreakdown.get(person.team_id) ?? {
        team_id: person.team_id, team_name: person.team_name, member_count: 0,
        working_days: person.count.workingDays, hours_per_day: person.hours_per_day,
        scheduled_working_days: person.count.scheduledWorkingDays,
        holiday_working_days: person.count.holidayWorkingDays,
        capacity_before_time_off: 0, time_off_hours: 0, total_capacity: 0,
      };
      group.member_count += 1;
      group.capacity_before_time_off += person.count.baseHours;
      group.time_off_hours += person.count.baseHours - person.count.hours;
      group.total_capacity += person.count.hours;
      capacityBreakdown.set(person.team_id, group);
    }

    const thresholds = filteredRows[0]?.thresholds ?? DEFAULT_UTILIZATION_THRESHOLDS;
    const total_utilization = capacity > 0
      ? ((loggedToDate / (capacity * 3600)) * 100).toFixed(1)
      : loggedToDate > 0 ? "100+" : "0";

    const pendingSeconds = result.rows.reduce((total, row) => total + Number(row.pending_time ?? 0), 0);

    return res.status(200).send(reportResponse({
      filteredRows: filteredRows.map(({ count, changed_ids, removed_ids, ...person }) => ({
        ...person, changed_entries: changed_ids.length, removed_entries: left(removed_ids).length,
      })).sort((a, b) => b.logged_time - a.logged_time),
      totals: {
        total_time_logs: (totalLogged / 3600).toFixed(2),
        utilization_time_logs: (loggedToDate / 3600).toFixed(2),
        total_estimated_hours: capacity.toString(),
        full_period_capacity_hours: sum(person => person.full_period_working_hours).toString(),
        capacity_through: capacityThrough,
        total_utilization,
        // Judged before rounding, by the same rule as each row
        utilization_state: capacityState(loggedToDate, capacity, thresholds),
        utilization_thresholds: thresholds,
        generated_at: new Date().toISOString(),
        // The snapshot the totals were read from; sent back as `changes_since` next time.
        view_snapshot: result.rows[0]?.view_snapshot ?? null,
        changed_entries: changesSince ? changed.size : null,
        removed_entries: changesSince ? removed.size : null,
        resolved_range: { ...range, timezone: tz },
        capacity_breakdown: [...capacityBreakdown.values()],
      },
    }, approval, pendingSeconds));
  }

  /**
   * One row per person across the selected teams: logged time adds up, and
   * capacity counts once, using the team whose schedule expects the most.
   */
  private static async summarisePeople(rows: any[], range: { from: string; to: string }, through: string | null): Promise<IPersonCapacity[]> {
    const teamIds = [...new Set<string>(rows.map(row => row.team_id))];
    const configs = new Map(await Promise.all(teamIds.map(async teamId =>
      [teamId, await loadTeamCapacityConfig(teamId, range.from, range.to)] as const)));
    const timeOff = await loadTimeOff(rows.map(row => row.team_member_id).filter(Boolean), range.from, range.to);

    const memberships = new Map<string, any[]>();
    for (const row of rows) {
      const key = row.user_id || row.team_member_id;
      memberships.set(key, [...(memberships.get(key) ?? []), row]);
    }

    return [...memberships.values()].map(own => {
      // Leave recorded in any of the person's teams applies to them, once.
      const leave = [...new Map(own
        .flatMap(row => timeOff.get(row.team_member_id) ?? [])
        .map(entry => [JSON.stringify(entry), entry])).values()];
      const active = own.filter(row => row.active !== false);
      const candidates = (active.length ? active : own).map(row => {
        const config = configs.get(row.team_id)!;
        const expected = active.length ? config : { ...config, hoursPerDay: 0 };
        return {
          row,
          config,
          full: countCapacity(expected, leave, range.from, range.to),
          toDate: countCapacity(expected, leave, range.from, through),
        };
      });
      const primary = candidates.reduce((best, next) => next.full.hours > best.full.hours ? next : best);

      const total = (field: string) => own.reduce((value, row) => value + Number(row[field] || 0), 0);
      const ids = (field: string) => [...new Set<string>(own.flatMap(row => row[field] ?? []))];
      const logged = total("logged_time");
      const loggedToDate = total("logged_to_date");
      const capacity = primary.toDate.hours;
      const percent = capacity > 0 ? (loggedToDate / (capacity * 3600)) * 100 : loggedToDate > 0 ? 100 : 0;
      const hours = logged / 3600;

      return {
        team_member_id: primary.row.team_member_id,
        user_id: primary.row.user_id,
        team_id: primary.row.team_id,
        team_name: primary.config.teamName,
        email: primary.row.email,
        name: primary.row.name,
        color_code: getColor(primary.row.name),
        deactivated: active.length === 0,
        logged_time: logged,
        logged_to_date: loggedToDate,
        changed_ids: ids("changed_ids"),
        removed_ids: ids("removed_ids"),
        value: parseFloat(hours.toFixed(2)),
        utilized_hours: hours.toFixed(2),
        total_working_hours: capacity,
        full_period_working_hours: primary.full.hours,
        over_under_utilized_hours: (loggedToDate / 3600 - capacity).toFixed(2),
        utilization_percent: percent.toFixed(2),
        utilization_state: capacityState(loggedToDate, capacity, primary.config.thresholds),
        thresholds: primary.config.thresholds,
        hours_per_day: primary.config.hoursPerDay,
        count: primary.toDate,
      };
    });
  }

  private static getEstimated(project: any, type: string) {
    // if (project.estimated_man_days === 0 || project.estimated_working_days === 0) {
    //     return (parseFloat(moment.duration(project.estimated, "minutes").asHours().toFixed(2)) / int(project.hours_per_day)).toFixed(2)
    // }

    switch (type) {
      case IToggleOptions.MAN_DAYS:
        return project.estimated_man_days ?? 0;;

      case IToggleOptions.WORKING_DAYS:
        return project.estimated_working_days ?? 0;;

      default:
        return 0;
    }
  }

  @HandleExceptions()
  public static async getEstimatedVsActual(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const validationError = validateReportingRequestShape(req.body);
    if (validationError) {
      return res.status(400).send(new ServerResponse(false, null, validationError));
    }

    const archived = includeArchivedProjects(req.query.archived);

    const teams = (req.body.teams || []) as string[];
    const projects = (req.body.projects || []) as string[];

    // Use parameterized queries - start from $1 since teams aren't used in the query
    const { clause: projectIdsClause, params: projectIdsParams } = SqlHelper.buildInClause(projects, 1);
    let paramOffset = projectIdsParams.length + 1;

    const categories = (req.body.categories || []) as string[];
    const noCategory = req.body.selectNoCategory || req.body.noCategory || false;
    const { type, billable } = req.body;

    if (!teams.length || !projects.length)
      return res.status(200).send(new ServerResponse(true, []));

    const { duration, date_range } = req.body;
    const userTimezone = req.user?.id ? await this.getUserTimezone(req.user.id) : "UTC";

    const { clause: durationClause, params: durationParams } = this.getDateRangeClause(duration || DATE_RANGES.LAST_WEEK, date_range, paramOffset, userTimezone);
    paramOffset += durationParams.length;

    const { clause: archivedClause, params: archivedParams } = await this.getArchivedProjectsClause(archived, req.user?.id || "", "p.id", paramOffset);
    paramOffset += archivedParams.length;

    const billableQuery = this.buildBillableQuery(billable);

    // Prepare projects filter
    let projectsFilter = "";
    if (projects.length > 0) {
      projectsFilter = `AND p.id IN (${projectIdsClause})`;
    } else {
      // If no projects are selected, don't show any data
      projectsFilter = `AND 1=0`; // This will match no rows
    }

    // Prepare categories filter - updated logic
    let categoriesFilter = "";
    let categoryParams: any[] = [];
    if (categories.length > 0 && noCategory) {
      // Both specific categories and "No Category" are selected
      // Use parameterized query
      const { clause: categoryIdsClause, params: catParams } = SqlHelper.buildInClause(categories, paramOffset);
      categoriesFilter = `AND (p.category_id IS NULL OR p.category_id IN (${categoryIdsClause}))`;
      categoryParams = catParams;
    } else if (categories.length === 0 && noCategory) {
      // Only "No Category" is selected
      categoriesFilter = `AND p.category_id IS NULL`;
    } else if (categories.length > 0 && !noCategory) {
      // Only specific categories are selected
      // Use parameterized query
      const { clause: categoryIdsClause, params: catParams } = SqlHelper.buildInClause(categories, paramOffset);
      categoriesFilter = `AND p.category_id IN (${categoryIdsClause})`;
      categoryParams = catParams;
    } else {
      // categories.length === 0 && !noCategory - no categories selected, show nothing
      categoriesFilter = `AND 1=0`; // This will match no rows
    }

    const approval = await resolveReportApproval(req);
    const queryParams = [...projectIdsParams, ...durationParams, ...archivedParams, ...categoryParams];
    const onlyWhen = (filter: ApprovedTimeFilter | null) =>
      filter ? `${approvedTimeSql(filter, queryParams, "task_work_log.user_id", "task_work_log.created_at", " FILTER (WHERE ")})` : "";
    const counted = onlyWhen(countedFilter(approval));
    const waiting = pendingFilter(approval);
    const pendingColumn = waiting
      ? `
            COALESCE(SUM(task_work_log.time_spent)${onlyWhen(waiting)}, 0) AS pending_time,`
      : "";

    const q = `
        SELECT p.id,
            p.name,
            p.end_date,
            p.hours_per_day,
            p.estimated_man_days::INT,
            p.estimated_working_days::INT,
            COALESCE(SUM(task_work_log.time_spent)${counted}, 0) AS logged_time,${pendingColumn}
            (SELECT COALESCE(SUM(total_minutes), 0)
            FROM tasks
            WHERE project_id = p.id) AS estimated,
            p.color_code
        FROM projects p
                LEFT JOIN tasks ON tasks.project_id = p.id
                LEFT JOIN task_work_log ON task_work_log.task_id = tasks.id
        WHERE p.id IN (${projectIdsClause}) ${durationClause} ${archivedClause} ${categoriesFilter} ${billableQuery}
        GROUP BY p.id, p.name, p.end_date, p.hours_per_day, p.estimated_man_days, p.estimated_working_days, p.color_code
        ORDER BY logged_time DESC;`;

    const result = await db.query(q, queryParams);

    const data = [];
    let pendingSeconds = 0;

    for (const project of result.rows) {
      pendingSeconds += Number(project.pending_time ?? 0);
      delete project.pending_time;
      const durationInHours = parseFloat(moment.duration(project.logged_time, "seconds").asHours().toFixed(2));
      const hoursPerDay = parseFloat(project.hours_per_day ?? 0);

      project.value = hoursPerDay > 0 ? parseFloat((durationInHours / hoursPerDay).toFixed(2)) : 0;

      project.estimated_value = this.getEstimated(project, type);
      project.estimated_man_days = project.estimated_man_days ?? 0;
      project.estimated_working_days = project.estimated_working_days ?? 0;
      project.hours_per_day = project.hours_per_day ?? 0;

      if (project.value > 0 || project.estimated_value > 0) {
        data.push(project);
      }

    }

    return res.status(200).send(reportResponse(data, approval, pendingSeconds));
  }
}
