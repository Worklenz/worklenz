import moment from "moment";
import db from "../../config/db";
import HandleExceptions from "../../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import { getColor, int, log_error } from "../../shared/utils";
import ReportingControllerBase from "./reporting-controller-base";
import { DATE_RANGES } from "../../shared/constants";
import Excel from "exceljs";
import ChartJsImage from "chartjs-to-image";
import { SqlHelper } from "../../shared/sql-helpers";

enum IToggleOptions {
  'WORKING_DAYS' = 'WORKING_DAYS', 'MAN_DAYS' = 'MAN_DAYS'
}

export default class ReportingAllocationController extends ReportingControllerBase {
  // Helper method to build billable query with custom table alias
  private static buildBillableQueryWithAlias(selectedStatuses: { billable: boolean; nonBillable: boolean }, tableAlias: string = 'tasks'): string {
    const { billable, nonBillable } = selectedStatuses;

    if (billable && nonBillable) {
      // Both are enabled, no need to filter
      return "";
    } else if (billable && !nonBillable) {
      // Only billable is enabled - show only billable tasks
      return ` AND ${tableAlias}.billable IS TRUE`;
    } else if (!billable && nonBillable) {
      // Only non-billable is enabled - show only non-billable tasks
      return ` AND ${tableAlias}.billable IS FALSE`;
    } else {
      // Neither selected - this shouldn't happen in normal UI flow
      return "";
    }
  }

  public static async getTimeLoggedByProjects(projects: string[], users: string[], key: string, dateRange: string[], archived = false, user_id = "", billable: { billable: boolean; nonBillable: boolean }, throwOnError = false): Promise<any> {
    try {
      // Use SqlHelper.buildInClause for safe IN clauses
      // Start from $2 because $1 is used for 'archived' parameter in subqueries
      const { clause: projectIdsClause, params: projectIdsParams } = SqlHelper.buildInClause(projects, 2);

      // For getTotalTimeLogsByUser: duration comes after projectIds, then userIds
      const { clause: durationClauseForUser, params: durationParamsForUser } = this.getDateRangeClause(key || DATE_RANGES.LAST_WEEK, dateRange, 2 + projectIdsParams.length);
      const { clause: userIdsClauseForUser, params: userIdsParamsForUser } = SqlHelper.buildInClause(users, 2 + projectIdsParams.length + durationParamsForUser.length);

      // For getTotalTimeLogsByProject: duration comes after projectIds, then userIds
      const { clause: durationClauseForProject, params: durationParamsForProject } = this.getDateRangeClause(key || DATE_RANGES.LAST_WEEK, dateRange, 2 + projectIdsParams.length);
      const { clause: userIdsClauseForProject, params: userIdsParamsForProject } = SqlHelper.buildInClause(users, 2 + projectIdsParams.length + durationParamsForProject.length);

      let paramOffset = 2 + projectIdsParams.length + userIdsParamsForProject.length + durationParamsForProject.length;

      let archivedClause = "";
      let archivedParams: any[] = [];
      if (!archived) {
        archivedClause = `AND projects.id NOT IN (SELECT project_id FROM archived_projects WHERE project_id = projects.id AND user_id = $${Number(paramOffset)})`;
        archivedParams = [user_id];
      }

      const billableQuery = this.buildBillableQuery(billable);

      const projectTimeLogs = await this.getTotalTimeLogsByProject(archived, durationClauseForProject, projectIdsClause, userIdsClauseForProject, archivedClause, billableQuery, projectIdsParams, durationParamsForProject, userIdsParamsForProject, archivedParams, throwOnError);
      const userTimeLogs = await this.getTotalTimeLogsByUser(archived, durationClauseForUser, projectIdsClause, userIdsClauseForUser, billableQuery, projectIdsParams, durationParamsForUser, userIdsParamsForUser, throwOnError);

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

      return { projectTimeLogs, userTimeLogs };
    } catch (error) {
      if (throwOnError) throw error;
      log_error(error);
    }
    return [];
  }

  private static async getTotalTimeLogsByProject(archived: boolean, durationClause: string, projectIdsClause: string, userIdsClause: string, archivedClause: string, billableQuery: string, projectIdsParams: any[], durationParams: any[], userIdsParams: any[], archivedParams: any[], throwOnError = false) {
    try {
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
                                  AND CASE WHEN ($1 IS TRUE) THEN tasks.project_id IS NOT NULL ELSE tasks.archived = FALSE END
                                  AND tasks.project_id = projects.id
                                  ${billableQuery}
                                  ${durationClause}) AS time_logged
                        FROM users
                        WHERE id IN (${userIdsClause})
                        ORDER BY name
                      ) r
               ) AS time_logs
            FROM projects
                LEFT JOIN sys_project_statuses sps ON projects.status_id = sps.id
            WHERE projects.id IN (${projectIdsClause}) ${archivedClause};`;

      const result = await db.query(q, [archived, ...projectIdsParams, ...durationParams, ...userIdsParams, ...archivedParams]);
      return result.rows;
    } catch (error) {
      if (throwOnError) throw error;
      log_error(error);
      return [];
    }
  }

  private static async getTotalTimeLogsByUser(archived: boolean, durationClause: string, projectIdsClause: string, userIdsClause: string, billableQuery: string, projectIdsParams: any[], durationParams: any[], userIdsParams: any[], throwOnError = false) {
    try {
      const q = `(SELECT id,
                    (SELECT COALESCE(SUM(time_spent), 0)
                    FROM task_work_log
                            LEFT JOIN tasks ON task_work_log.task_id = tasks.id
                    WHERE user_id = users.id
                    AND CASE WHEN ($1 IS TRUE) THEN tasks.project_id IS NOT NULL ELSE tasks.archived = FALSE END
                    AND tasks.project_id IN (${projectIdsClause})
                    ${billableQuery}
                    ${durationClause}) AS time_logged
                    FROM users
                    WHERE id IN (${userIdsClause})
                    ORDER BY name);`;
      const result = await db.query(q, [archived, ...projectIdsParams, ...durationParams, ...userIdsParams]);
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

    const { projectTimeLogs, userTimeLogs } = await this.getTimeLoggedByProjects(projectIds, userIds, req.body.duration, req.body.date_range, (req.query.archived === "true"), req.user?.id, billable);

    for (const [i, user] of users.entries()) {
      user.total_time = userTimeLogs[i].time_logged;
    }

    return res.status(200).send(new ServerResponse(true, { users, projects: projectTimeLogs }));
  }

  public static formatDurationDate = (date: Date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  @HandleExceptions()
  public static async export(req: IWorkLenzRequest, res: IWorkLenzResponse) {
    const teams = (req.query.teams as string)?.split(",").filter(t => t.trim());
    // Use parameterized queries
    const billable = req.body.billable ? req.body.billable : { billable: req.query.billable === "true", nonBillable: req.query.nonBillable === "true" };

    const projectIds = (req.query.projects as string)?.split(",").filter(p => p.trim());

    const duration = req.query.duration;

    const dateRange = (req.query.date_range as string)?.split(",");

    let start = "-";
    let end = "-";

    if (dateRange.length === 2) {
      start = dateRange[0] ? this.formatDurationDate(new Date(dateRange[0])).toString() : "-";
      end = dateRange[1] ? this.formatDurationDate(new Date(dateRange[1])).toString() : "-";
    } else {
      switch (duration) {
        case DATE_RANGES.YESTERDAY:
          start = moment().subtract(1, "day").format("YYYY-MM-DD").toString();
          break;
        case DATE_RANGES.LAST_WEEK:
          start = moment().subtract(1, "week").format("YYYY-MM-DD").toString();
          break;
        case DATE_RANGES.LAST_MONTH:
          start = moment().subtract(1, "month").format("YYYY-MM-DD").toString();
          break;
        case DATE_RANGES.LAST_QUARTER:
          start = moment().subtract(3, "months").format("YYYY-MM-DD").toString();
          break;
      }
      end = moment().format("YYYY-MM-DD").toString();
    }

    const users = await this.getUserIds(teams);
    const userIds = users.map((u: any) => u.id);

    const { projectTimeLogs, userTimeLogs } = await this.getTimeLoggedByProjects(projectIds, userIds, duration as string, dateRange, (req.query.include_archived === "true"), req.user?.id, billable);

    for (const [i, user] of users.entries()) {
      user.total_time = userTimeLogs[i].time_logged;
    }

    // excel file
    const exportDate = moment().format("MMM-DD-YYYY");
    const fileName = `Reporting Time Sheet - ${exportDate}`;
    const workbook = new Excel.Workbook();

    const sheet = workbook.addWorksheet("Reporting Time Sheet");

    sheet.columns = [
      { header: "Project", key: "project", width: 25 },
      { header: "Logged Time", key: "logged_time", width: 20 },
      { header: "Total", key: "total", width: 25 },
    ];

    sheet.getCell("A1").value = `Reporting Time Sheet`;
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
    const archived = req.query.archived === "true";

    const teams = (req.body.teams || []) as string[]; // ids
    const projects = (req.body.projects || []) as string[];
    const categories = (req.body.categories || []) as string[];
    const noCategory = req.body.noCategory || true;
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

    const { clause: durationClause, params: durationParams } = this.getDateRangeClause(duration || DATE_RANGES.LAST_WEEK, date_range, paramOffset);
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

    const q = `
        SELECT p.id,
            p.name,
            COALESCE(SUM(task_work_log.time_spent), 0) AS logged_time,
            COALESCE(SUM(tasks.total_minutes), 0) AS estimated,
            p.color_code
        FROM projects p
                LEFT JOIN tasks ON tasks.project_id = p.id
                LEFT JOIN task_work_log ON task_work_log.task_id = tasks.id
        WHERE ${projectsFilter} ${durationClause} ${archivedClause} ${categoriesFilter} ${billableQuery}
        GROUP BY p.id, p.name, p.color_code
        ORDER BY logged_time DESC;`;

    const result = await db.query(q, [...projectIdsParams, ...durationParams, ...archivedParams, ...categoryParams]);

    const utilization = (req.body.utilization || []) as string[];

    const data = [];

    for (const project of result.rows) {
      project.value = project.logged_time ? parseFloat(moment.duration(project.logged_time, "seconds").asHours().toFixed(2)) : 0;
      project.estimated_value = project.estimated ? parseFloat(moment.duration(project.estimated, "minutes").asHours().toFixed(2)) : 0;

      if (project.value > 0) {
        data.push(project);
      }

    }

    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async getMemberTimeSheets(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const archived = req.query.archived === "true";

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

    // Calculate the date range (start and end)
    let startDate: moment.Moment;
    let endDate: moment.Moment;
    if (date_range && date_range.length === 2) {
      startDate = moment(date_range[0]);
      endDate = moment(date_range[1]);
    } else if (duration === DATE_RANGES.ALL_TIME) {
      // Fetch the earliest start_date (or created_at if null) from selected projects
      // Use parameterized queries
      let minDateQuery: string;
      let minDateParams: any[];
      if (projects.length > 0) {
        // Build a temporary clause just for this query
        const { clause: tempProjectClause, params: tempProjectParams } = SqlHelper.buildInClause(projects, 1);
        minDateQuery = `SELECT MIN(COALESCE(start_date, created_at)) as min_date FROM projects WHERE id IN (${tempProjectClause})`;
        minDateParams = tempProjectParams;
      } else {
        minDateQuery = `SELECT MIN(COALESCE(start_date, created_at)) as min_date FROM projects WHERE team_id IN (${teamIdsClause})`;
        minDateParams = teamIdsParams;
      }
      const minDateResult = await db.query(minDateQuery, minDateParams);
      const minDate = minDateResult.rows[0]?.min_date;
      startDate = minDate ? moment(minDate) : moment('2000-01-01');
      endDate = moment();
    } else {
      switch (duration) {
        case DATE_RANGES.YESTERDAY:
          startDate = moment().subtract(1, "day");
          endDate = moment().subtract(1, "day");
          break;
        case DATE_RANGES.LAST_WEEK:
          startDate = moment().subtract(1, "week").startOf("isoWeek");
          endDate = moment().subtract(1, "week").endOf("isoWeek");
          break;
        case DATE_RANGES.LAST_MONTH:
          startDate = moment().subtract(1, "month").startOf("month");
          endDate = moment().subtract(1, "month").endOf("month");
          break;
        case DATE_RANGES.LAST_QUARTER:
          startDate = moment().subtract(3, "months").startOf("quarter");
          endDate = moment().subtract(1, "quarter").endOf("quarter");
          break;
        default:
          startDate = moment().startOf("day");
          endDate = moment().endOf("day");
      }
    }

    const billableQuery = this.buildBillableQueryWithAlias(billable, 't');
    const members = (req.body.members || []) as string[];
    const practiceIds = (req.body.practice_ids || []) as string[];
    const departmentIds = (req.body.department_ids || []) as string[];

    // Build all filters in the order they appear in the query to ensure parameter positions match
    // Query parameter order: teams (main WHERE), dates (subquery), projects (subquery), categories (subquery), archived (subquery), practices (main WHERE), departments (main WHERE), members (main WHERE)

    let paramOffsetForFilters = teamIdsParams.length + 1;

    // 1. Duration filter (appears first in subquery)
    let customDurationClause = "";
    let customDurationParams: any[] = [];
    if (date_range && date_range.length === 2) {
      const start = moment(date_range[0]).format("YYYY-MM-DD");
      const end = moment(date_range[1]).format("YYYY-MM-DD");
      const timezone = await this.getUserTimezone(req.user?.id || "");
      customDurationClause = `AND twl.created_at >= ($${Number(paramOffsetForFilters)}::date)::timestamp AT TIME ZONE $${Number(paramOffsetForFilters) + 2}::text
        AND twl.created_at < (($${Number(paramOffsetForFilters) + 1}::date + 1)::timestamp AT TIME ZONE $${Number(paramOffsetForFilters) + 2}::text)`;
      customDurationParams = [start, end, timezone];
      paramOffsetForFilters += customDurationParams.length;
    } else {
      const key = duration || DATE_RANGES.LAST_WEEK;
      if (key === DATE_RANGES.YESTERDAY)
        customDurationClause = "AND twl.created_at >= (CURRENT_DATE - INTERVAL '1 day')::DATE AND twl.created_at < CURRENT_DATE::DATE";
      else if (key === DATE_RANGES.LAST_WEEK)
        customDurationClause = "AND twl.created_at >= (CURRENT_DATE - INTERVAL '1 week')::DATE AND twl.created_at < CURRENT_DATE::DATE + INTERVAL '1 day'";
      else if (key === DATE_RANGES.LAST_MONTH)
        customDurationClause = "AND twl.created_at >= (CURRENT_DATE - INTERVAL '1 month')::DATE AND twl.created_at < CURRENT_DATE::DATE + INTERVAL '1 day'";
      else if (key === DATE_RANGES.LAST_QUARTER)
        customDurationClause = "AND twl.created_at >= (CURRENT_DATE - INTERVAL '3 months')::DATE AND twl.created_at < CURRENT_DATE::DATE + INTERVAL '1 day'";
    }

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

    // Modified query to start from team members and calculate filtered time logs
    // This query ensures ALL active team members are included, even if they have no logged time
    const q = `
      SELECT 
        tmiv.team_member_id, 
        tmiv.team_id,
        tmiv.email, 
        tmiv.name, 
        COALESCE(
          (SELECT SUM(twl.time_spent)
           FROM task_work_log twl
           LEFT JOIN tasks t ON t.id = twl.task_id
           LEFT JOIN projects p ON p.id = t.project_id
           WHERE twl.user_id = tmiv.user_id
             ${customDurationClause}
             ${conditionalProjectsFilter}
             ${conditionalCategoriesFilter}
             ${archivedClause}
             ${billableQuery}
             AND p.team_id = tmiv.team_id
          ), 0
        ) AS logged_time
      FROM team_member_info_view tmiv
      WHERE tmiv.team_id IN (${teamIdsClause})
        AND tmiv.active = TRUE
        ${practicesFilter}
        ${departmentsFilter}
        ${membersFilter}
      GROUP BY tmiv.email, tmiv.name, tmiv.team_member_id, tmiv.user_id, tmiv.team_id
      ORDER BY logged_time DESC;`;

    // Pass all parameters in order matching the query:
    // 1. teamIdsClause (main WHERE clause)
    // 2. customDurationParams (subquery filter - appears first)
    // 3. conditionalProjectParams (subquery filter - appears second)
    // 4. conditionalCategoryParams (subquery filter - appears third)
    // 5. archivedParams (subquery filter - appears fourth)
    // 6. practiceParams (main WHERE clause)
    // 7. departmentParams (main WHERE clause)
    // 8. memberParams (main WHERE clause)
    const queryParams = [...teamIdsParams, ...customDurationParams, ...conditionalProjectParams, ...conditionalCategoryParams, ...archivedParams, ...practiceParams, ...departmentParams, ...memberParams];
    const result = await db.query(q, queryParams);
    const utilization = (req.body.utilization || []) as string[];

    // Each member uses the schedule of their own team, including holidays and leave.
    // Reporting may include teams from different organizations with different schedules.
    const teamCapacityEntries = await Promise.all([...new Set<string>(result.rows.map((row: { team_id: string }) => row.team_id))].map(async teamId => {
      const teamIdsClause = "$1";
      const teamIdsParams = [teamId];
      // Get organization working days
      const orgWorkingDaysQuery = `
        SELECT monday, tuesday, wednesday, thursday, friday, saturday, sunday
        FROM organization_working_days
        WHERE organization_id IN (
          SELECT t.organization_id
          FROM teams t
          WHERE t.id IN (${teamIdsClause})
          LIMIT 1
        );
      `;
      const orgWorkingDaysResult = await db.query(orgWorkingDaysQuery, teamIdsParams);
      const workingDaysConfig = orgWorkingDaysResult.rows[0] || {
        monday: true,
        tuesday: true,
        wednesday: true,
        thursday: true,
        friday: true,
        saturday: false,
        sunday: false
      };

      // Get organization ID for holiday queries
      // Use parameterized query
      const orgIdQuery = `SELECT t.organization_id, t.name AS team_name FROM teams t WHERE t.id IN (${teamIdsClause}) LIMIT 1`;
      const orgIdResult = await db.query(orgIdQuery, teamIdsParams);
      const organizationId = orgIdResult.rows[0]?.organization_id;

      // Fetch organization holidays within the date range. Do not hide rows that
      // share a name/date with another country's official holiday (e.g. Christmas).
      // Leftover auto-synced rows are removed on country change instead.
      const orgHolidaysQuery = `
        SELECT oh.date
        FROM organization_holidays oh
        LEFT JOIN holiday_types ht ON oh.holiday_type_id = ht.id
        WHERE oh.organization_id = $1
          AND oh.date >= $2::date
          AND oh.date <= $3::date
      `;
      const orgHolidaysResult = await db.query(orgHolidaysQuery, [
        organizationId,
        startDate.format('YYYY-MM-DD'),
        endDate.format('YYYY-MM-DD')
      ]);

      // Fetch country/state holidays if auto-sync is enabled
      let countryStateHolidays: any[] = [];
      const holidaySettingsQuery = `
        SELECT country_code, state_code, auto_sync_holidays
        FROM organization_holiday_settings
        WHERE organization_id = $1
      `;
      const holidaySettingsResult = await db.query(holidaySettingsQuery, [organizationId]);
      const holidaySettings = holidaySettingsResult.rows[0];

      if (holidaySettings?.auto_sync_holidays && holidaySettings.country_code) {
        // Fetch country holidays
        const countryHolidaysQuery = `
          SELECT date, is_recurring
          FROM country_holidays
          WHERE country_code = $1
            AND (
              (is_recurring = false AND date >= $2::date AND date <= $3::date) OR
              (is_recurring = true AND
               EXTRACT(MONTH FROM date) || '-' || EXTRACT(DAY FROM date) IN (
                 SELECT EXTRACT(MONTH FROM d::date) || '-' || EXTRACT(DAY FROM d::date)
                 FROM generate_series($2::date, $3::date, '1 day'::interval) d
               )
              )
            )
        `;
        const countryHolidaysResult = await db.query(countryHolidaysQuery, [
          holidaySettings.country_code,
          startDate.format('YYYY-MM-DD'),
          endDate.format('YYYY-MM-DD')
        ]);
        countryStateHolidays = countryStateHolidays.concat(countryHolidaysResult.rows);

        // Fetch state holidays if state_code is set
        if (holidaySettings.state_code) {
          const stateHolidaysQuery = `
            SELECT date, is_recurring
            FROM state_holidays
            WHERE country_code = $1 AND state_code = $2
              AND (
                (is_recurring = false AND date >= $3::date AND date <= $4::date) OR
                (is_recurring = true AND
                 EXTRACT(MONTH FROM date) || '-' || EXTRACT(DAY FROM date) IN (
                   SELECT EXTRACT(MONTH FROM d::date) || '-' || EXTRACT(DAY FROM d::date)
                   FROM generate_series($3::date, $4::date, '1 day'::interval) d
                 )
                )
              )
          `;
          const stateHolidaysResult = await db.query(stateHolidaysQuery, [
            holidaySettings.country_code,
            holidaySettings.state_code,
            startDate.format('YYYY-MM-DD'),
            endDate.format('YYYY-MM-DD')
          ]);
          countryStateHolidays = countryStateHolidays.concat(stateHolidaysResult.rows);
        }
      }

      // Create a Set of holiday dates for efficient lookup
      const holidayDates = new Set<string>();

      // Add organization holidays
      orgHolidaysResult.rows.forEach(row => {
        holidayDates.add(moment(row.date).format('YYYY-MM-DD'));
      });

      // Add country/state holidays (handling recurring holidays)
      countryStateHolidays.forEach(row => {
        const holidayDate = moment(row.date);
        if (row.is_recurring) {
          // For recurring holidays, check each year in the date range
          let checkDate = startDate.clone().month(holidayDate.month()).date(holidayDate.date());
          if (checkDate.isBefore(startDate)) {
            checkDate.add(1, 'year');
          }
          while (checkDate.isSameOrBefore(endDate)) {
            if (checkDate.isSameOrAfter(startDate)) {
              holidayDates.add(checkDate.format('YYYY-MM-DD'));
            }
            checkDate.add(1, 'year');
          }
        } else {
          holidayDates.add(holidayDate.format('YYYY-MM-DD'));
        }
      });

      // Count working days based on organization settings, excluding holidays
      let workingDays = 0;
      let scheduledWorkingDays = 0;
      let holidayWorkingDays = 0;
      let current = startDate.clone();
      while (current.isSameOrBefore(endDate, 'day')) {
        const day = current.isoWeekday();
        const currentDateStr = current.format('YYYY-MM-DD');

        // Check if it's a working day AND not a holiday
        if (
            (day === 1 && workingDaysConfig.monday) ||
            (day === 2 && workingDaysConfig.tuesday) ||
            (day === 3 && workingDaysConfig.wednesday) ||
            (day === 4 && workingDaysConfig.thursday) ||
            (day === 5 && workingDaysConfig.friday) ||
            (day === 6 && workingDaysConfig.saturday) ||
            (day === 7 && workingDaysConfig.sunday)
        ) {
          scheduledWorkingDays++;
          if (holidayDates.has(currentDateStr)) holidayWorkingDays++;
          else workingDays++;
        }
        current.add(1, 'day');
      }

      // Get organization working hours
      // Use parameterized query
      const orgWorkingHoursQuery = `SELECT hours_per_day FROM organizations WHERE id = (SELECT t.organization_id FROM teams t WHERE t.id IN (${teamIdsClause}) LIMIT 1)`;
      const orgWorkingHoursResult = await db.query(orgWorkingHoursQuery, teamIdsParams);
      const orgWorkingHours = orgWorkingHoursResult.rows[0]?.hours_per_day || 8;

      // Calculate total working hours with minimum baseline for non-working day scenarios
      let totalWorkingHours = workingDays * orgWorkingHours;
      let isNonWorkingPeriod = false;

      // If no working days but there might be logged time, set minimum baseline
      // This ensures that time logged on non-working days is treated as over-utilization
      // Business Logic: If someone works on weekends/holidays when workingDays = 0,
      // we use a minimal baseline (1 hour) so any logged time results in >100% utilization
      if (totalWorkingHours === 0) {
        totalWorkingHours = 1; // Minimal baseline to ensure over-utilization
        isNonWorkingPeriod = true;
      }
      return [teamId, { teamName: orgIdResult.rows[0]?.team_name || "", workingDays, scheduledWorkingDays, holidayWorkingDays, workingDaysConfig, holidayDates, orgWorkingHours: Number(orgWorkingHours), isNonWorkingPeriod }] as const;
    }));
    const teamCapacityConfigs = new Map(teamCapacityEntries);



    // Fetch approved leave/time-off overlapping the selected date range for these members.
    // Mirrors calculate_member_capacity() (used by the schedule/workload capacity view):
    // a full-day entry removes the whole day, a partial-day entry removes hours_off
    // (capped at the org's hours-per-day).
    interface IMemberTimeOffEntry {
      start: moment.Moment;
      end: moment.Moment;
      isFullDay: boolean;
      hoursOff: number | null;
    }
    const memberTimeOffMap = new Map<string, IMemberTimeOffEntry[]>();
    const memberIds: string[] = result.rows.map((r: any) => r.team_member_id).filter(Boolean);
    if (memberIds.length > 0) {
      const timeOffResult = await db.query(
        `SELECT team_member_id, start_date, end_date, is_full_day, hours_off
         FROM member_time_off
         WHERE team_member_id = ANY($1::uuid[])
           AND start_date::date <= $3::date
           AND end_date::date >= $2::date`,
        [memberIds, startDate.format('YYYY-MM-DD'), endDate.format('YYYY-MM-DD')]
      );
      timeOffResult.rows.forEach((row: any) => {
        const list = memberTimeOffMap.get(row.team_member_id) ?? [];
        list.push({
          start: moment(row.start_date),
          end: moment(row.end_date),
          isFullDay: row.is_full_day !== false,
          hoursOff: row.hours_off !== null ? parseFloat(row.hours_off) : null,
        });
        memberTimeOffMap.set(row.team_member_id, list);
      });
    }

    // Counts a member's expected working hours in the date range, subtracting holidays and
    // any overlapping time-off so members on leave aren't shown as under-utilized. Time-off
    // is only subtracted on days that are otherwise working days (not weekends/holidays),
    // matching calculate_member_capacity()'s day_flags -> holiday_check -> time_off_check chain.
    const calcMemberEffectiveWorkingHours = (
      config: NonNullable<ReturnType<typeof teamCapacityConfigs.get>>,
      timeOffEntries: IMemberTimeOffEntry[]
    ): number => {
      const { workingDaysConfig, holidayDates: holidays, orgWorkingHours } = config;
      let total = 0;
      const cur = startDate.clone();
      while (cur.isSameOrBefore(endDate, 'day')) {
        const day = cur.isoWeekday();
        const dateStr = cur.format('YYYY-MM-DD');
        const isWorkingDay =
          (day === 1 && workingDaysConfig.monday) ||
          (day === 2 && workingDaysConfig.tuesday) ||
          (day === 3 && workingDaysConfig.wednesday) ||
          (day === 4 && workingDaysConfig.thursday) ||
          (day === 5 && workingDaysConfig.friday) ||
          (day === 6 && workingDaysConfig.saturday) ||
          (day === 7 && workingDaysConfig.sunday);

        if (isWorkingDay && !holidays.has(dateStr)) {
          let fullDayOff = false;
          let partialOffHours = 0;
          for (const entry of timeOffEntries) {
            if (cur.isSameOrAfter(entry.start, 'day') && cur.isSameOrBefore(entry.end, 'day')) {
              if (entry.isFullDay) {
                fullDayOff = true;
              } else {
                partialOffHours += Math.min(entry.hoursOff ?? 0, orgWorkingHours);
              }
            }
          }
          const dayOffHours = fullDayOff ? orgWorkingHours : Math.min(partialOffHours, orgWorkingHours);
          total += Math.max(orgWorkingHours - dayOffHours, 0);
        }
        cur.add(1, 'day');
      }
      return total;
    };

    // calculate utilization state
    for (let i = 0, len = result.rows.length; i < len; i++) {
      const member = result.rows[i];
      const loggedSeconds = member.logged_time ? parseFloat(member.logged_time) : 0;
      const utilizedHours = loggedSeconds / 3600;

      // For individual members, use the same logic as total calculation
      let memberWorkingHours;
      let utilizationPercent;

      const capacityConfig = teamCapacityConfigs.get(member.team_id);
      if (!capacityConfig) throw new Error("Missing working schedule for member team");
      if (capacityConfig.isNonWorkingPeriod) {
        // Non-working period: each member's expected working hours is 0
        memberWorkingHours = 0;
        // Any time logged during non-working period is overtime
        utilizationPercent = loggedSeconds > 0 ? 100 : 0; // Show 100+ as numeric 100 for consistency
      } else {
        // Normal working period: subtract any approved leave (full-day or partial-day) that overlaps the range.
        const memberTimeOffEntries = memberTimeOffMap.get(member.team_member_id) ?? [];
        const rawMemberWorkingHours = calcMemberEffectiveWorkingHours(capacityConfig, memberTimeOffEntries);

        if (rawMemberWorkingHours > 0) {
          memberWorkingHours = rawMemberWorkingHours;
          utilizationPercent = loggedSeconds
            ? ((loggedSeconds / (memberWorkingHours * 3600)) * 100)
            : 0;
        } else {
          // No expected working hours for this member in the range (e.g. fully on leave,
          // or every day is a holiday/weekend) - expected capacity is genuinely 0, not a
          // divide-by-zero placeholder. Any time logged anyway is flagged as overtime,
          // matching the org-wide isNonWorkingPeriod handling above.
          memberWorkingHours = 0;
          utilizationPercent = loggedSeconds > 0 ? 100 : 0;
        }
      }
      const overUnder = utilizedHours - memberWorkingHours;

      member.value = utilizedHours ? parseFloat(utilizedHours.toFixed(2)) : 0;
      member.color_code = getColor(member.name);
      member.total_working_hours = memberWorkingHours;
      member.utilization_percent = utilizationPercent.toFixed(2);
      member.utilized_hours = utilizedHours.toFixed(2);
      member.over_under_utilized_hours = overUnder.toFixed(2);

      if (utilizationPercent < 90) {
        member.utilization_state = 'under';
      } else if (utilizationPercent <= 110) {
        member.utilization_state = 'optimal';
      } else {
        member.utilization_state = 'over';
      }
    }


    // Apply utilization filter
    let filteredRows;
    if (utilization.length > 0) {
      // Filter to only show selected utilization states
      filteredRows = result.rows.filter(member => utilization.includes(member.utilization_state));
    } else {
      // No utilization states selected
      // If we reached here, it means at least one other filter was applied
      // so we show all members (don't filter by utilization)
      filteredRows = result.rows;
    }

    // Optionally exclude members with no logged time
    const showOnlyMembersWithTimeLogs =
      req.body.showOnlyMembersWithTimeLogs === true;

    if (showOnlyMembersWithTimeLogs) {
      filteredRows = filteredRows.filter(
        member => Number(member.logged_time) > 0
      );
    }

    // Calculate totals
    const total_time_logs = filteredRows.reduce((sum, member) => sum + parseFloat(member.logged_time || '0'), 0);

    const total_estimated_hours = filteredRows.reduce((sum, member) => sum + (member.total_working_hours || 0), 0);
    const capacityBreakdown = new Map<string, {
      team_id: string; team_name: string; member_count: number; working_days: number;
      scheduled_working_days: number; holiday_working_days: number;
      hours_per_day: number; capacity_before_time_off: number; time_off_hours: number; total_capacity: number;
    }>();
    for (const member of filteredRows) {
      const config = teamCapacityConfigs.get(member.team_id);
      if (!config) throw new Error("Missing working schedule for member team");
      const group = capacityBreakdown.get(member.team_id) ?? {
        team_id: member.team_id, team_name: config.teamName, member_count: 0,
        working_days: config.workingDays, hours_per_day: config.orgWorkingHours,
        scheduled_working_days: config.scheduledWorkingDays, holiday_working_days: config.holidayWorkingDays,
        capacity_before_time_off: 0, time_off_hours: 0, total_capacity: 0,
      };
      const baseline = config.workingDays * config.orgWorkingHours;
      group.member_count += 1;
      group.capacity_before_time_off += baseline;
      group.time_off_hours += Math.max(0, baseline - member.total_working_hours);
      group.total_capacity += member.total_working_hours;
      capacityBreakdown.set(member.team_id, group);
    }
    const total_utilization = total_estimated_hours > 0
      ? ((total_time_logs / (total_estimated_hours * 3600)) * 100).toFixed(1)
      : total_time_logs > 0 ? "100+" : "0";

    return res.status(200).send(new ServerResponse(true, {
      filteredRows,
      totals: {
        total_time_logs: ((total_time_logs / 3600).toFixed(2)).toString(),
        total_estimated_hours: total_estimated_hours.toString(),
        total_utilization: total_utilization.toString(),
        capacity_breakdown: [...capacityBreakdown.values()],
      },
    }));
  }

  @HandleExceptions()
  public static async exportTest(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {

    const archived = req.query.archived === "true";
    const teamId = this.getCurrentTeamId(req);
    const { duration, date_range } = req.query;

    const durationClause = this.getDateRangeClause(duration as string || DATE_RANGES.LAST_WEEK, date_range as string[]);

    let archivedClause = "";
    let archivedParams: any[] = [];
    if (!archived) {
      archivedClause = `AND p.id NOT IN (SELECT project_id FROM archived_projects WHERE project_id = p.id AND user_id = $2)`;
      archivedParams = [req.user?.id];
    }

    const q = `
        SELECT p.id,
            p.name,
            (SELECT SUM(time_spent)) AS logged_time,
            SUM(total_minutes) AS estimated,
            color_code
        FROM projects p
                LEFT JOIN tasks t ON t.project_id = p.id
                LEFT JOIN task_work_log ON task_work_log.task_id = t.id
        WHERE in_organization(p.team_id, $1)
        ${durationClause} ${archivedClause}
        GROUP BY p.id, p.name
        ORDER BY p.name ASC;`;
    const result = await db.query(q, [teamId, ...archivedParams]);

    const labelsX = [];
    const dataX = [];

    for (const project of result.rows) {
      project.value = project.logged_time ? parseFloat(moment.duration(project.logged_time, "seconds").asHours().toFixed(2)) : 0;
      project.estimated_value = project.estimated ? parseFloat(moment.duration(project.estimated, "minutes").asHours().toFixed(2)) : 0;
      labelsX.push(project.name);
      dataX.push(project.value || 0);
    }

    const chart = new ChartJsImage();
    chart.setConfig({
      type: "bar",
      data: {
        labels: labelsX,
        datasets: [
          { label: "", data: dataX }
        ]
      },
    });
    chart.setWidth(1920).setHeight(1080).setBackgroundColor("transparent");
    const url = chart.getUrl();
    chart.toFile("test.png");
    return res.status(200).send(new ServerResponse(true, url));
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
    const archived = req.query.archived === "true";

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

    const { clause: durationClause, params: durationParams } = this.getDateRangeClause(duration || DATE_RANGES.LAST_WEEK, date_range, paramOffset);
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

    const q = `
        SELECT p.id,
            p.name,
            p.end_date,
            p.hours_per_day::INT,
            p.estimated_man_days::INT,
            p.estimated_working_days::INT,
            COALESCE(SUM(task_work_log.time_spent), 0) AS logged_time,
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

    const queryParams = [...projectIdsParams, ...durationParams, ...archivedParams, ...categoryParams];
    const result = await db.query(q, queryParams);

    const data = [];

    for (const project of result.rows) {
      const durationInHours = parseFloat(moment.duration(project.logged_time, "seconds").asHours().toFixed(2));
      const hoursPerDay = parseInt(project.hours_per_day ?? 1);

      project.value = parseFloat((durationInHours / hoursPerDay).toFixed(2)) ?? 0;

      project.estimated_value = this.getEstimated(project, type);
      project.estimated_man_days = project.estimated_man_days ?? 0;
      project.estimated_working_days = project.estimated_working_days ?? 0;
      project.hours_per_day = project.hours_per_day ?? 0;

      if (project.value > 0 || project.estimated_value > 0) {
        data.push(project);
      }

    }

    return res.status(200).send(new ServerResponse(true, data));
  }
}
