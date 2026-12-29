import moment from "moment";
import HandleExceptions from "../../../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../../interfaces/worklenz-response";
import ReportingProjectsBase from "./reporting-projects-base";
import Excel from "exceljs";
import ReportingControllerBase from "../reporting-controller-base";
import { groupByViewerDay, reportingExportDate, reportingPeriodLabel, resolveReportingDateRange, validateReportingRequestShape } from "../reporting-date-range";
import { ServerResponse } from "../../../models/server-response";
import { DATE_RANGES } from "../../../shared/constants";
import db from "../../../config/db";
import { countedFilter, resolveReportApproval } from "../../../services/timesheets/approved-time.service";
import { APPROVED_ONLY_LABEL, ApprovedTimeFilter, approvedTimeSql } from "../../../shared/approved-time-filter";

export default class ReportingProjectsExportController extends ReportingProjectsBase {

  @HandleExceptions()
  public static async export(req: IWorkLenzRequest, res: IWorkLenzResponse) {
    const teamId = this.getCurrentTeamId(req);
    const teamName = (req.query.team_name as string)?.trim() || null;

    const results = await ReportingControllerBase.exportProjectsAll(teamId as string);

    // excel file
    const exportDate = moment().format("MMM-DD-YYYY");
    const fileName = `${teamName} projects - ${exportDate}`;
    const workbook = new Excel.Workbook();

    const sheet = workbook.addWorksheet("Projects");

    // define columns in table
    sheet.columns = [
      { header: "Project", key: "name", width: 30 },
      { header: "Client", key: "client", width: 20 },
      { header: "Category", key: "category", width: 20 },
      { header: "Status", key: "status", width: 20 },
      { header: "Start Date", key: "start_date", width: 20 },
      { header: "End Date", key: "end_date", width: 20 },
      { header: "Days Left/Overdue", key: "days_left", width: 20 },
      { header: "Estimated Hours", key: "estimated_hours", width: 20 },
      { header: "Actual Hours", key: "actual_hours", width: 20 },
      { header: "Done Tasks(%)", key: "done_tasks", width: 20 },
      { header: "Doing Tasks(%)", key: "doing_tasks", width: 20 },
      { header: "Todo Tasks(%)", key: "todo_tasks", width: 20 },
      { header: "Last Activity", key: "last_activity", width: 20 },
      { header: "Project Health", key: "project_health", width: 20 },
      { header: "Project Update", key: "project_update", width: 20 }
    ];

    // set title
    sheet.getCell("A1").value = `Projects from ${teamName}`;
    sheet.mergeCells("A1:O1");
    sheet.getCell("A1").alignment = { horizontal: "center" };
    sheet.getCell("A1").style.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "D9D9D9" } };
    sheet.getCell("A1").font = { size: 16 };

    // set export date
    sheet.getCell("A2").value = `Exported on : ${exportDate}`;
    sheet.mergeCells("A2:O2");
    sheet.getCell("A2").alignment = { horizontal: "center" };
    sheet.getCell("A2").style.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "F2F2F2" } };
    sheet.getCell("A2").font = { size: 12 };

    // set duration
    // const start = 'duartion start';
    // const end = 'duartion end';
    // sheet.getCell("A3").value = `From : ${start} To : ${end}`;
    // sheet.mergeCells("A3:D3");

    // set table headers
    sheet.getRow(4).values = ["Project", "Client", "Category", "Status", "Start Date", "End Date", "Days Left/Overdue", "Estimated Hours", "Actual Hours", "Done Tasks(%)", "Doing Tasks(%)", "Todo Tasks(%)", "Last Activity", "Project Health", "Project Update"];
    sheet.getRow(4).font = { bold: true };

    // set table data
    for (const item of results.projects) {

      if (item.is_overdue && item.days_left) {
        item.days_left = `-${item.days_left}`;
      }

      if (item.is_today) {
        item.days_left = `Today`;
      }

      sheet.addRow({
        name: item.name,
        client: item.client ? item.client : "-",
        category: item.category_name ? item.category_name : "-",
        status: item.status_name ? item.status_name : "-",
        start_date: item.start_date ? moment(item.start_date).format("YYYY-MM-DD") : "-",
        end_date: item.end_date ? moment(item.end_date).format("YYYY-MM-DD") : "-",
        days_left: item.days_left ? item.days_left.toString() : "-",
        estimated_hours: item.estimated_time ? item.estimated_time.toString() : "-",
        actual_hours: item.actual_time ? item.actual_time.toString() : "-",
        done_tasks: item.tasks_stat.done ? `${item.tasks_stat.done}` : "-",
        doing_tasks: item.tasks_stat.doing ? `${item.tasks_stat.doing}` : "-",
        todo_tasks: item.tasks_stat.todo ? `${item.tasks_stat.todo}` : "-",
        last_activity: item.last_activity ? item.last_activity.last_activity_string : "-",
        project_health: item.project_health,
        project_update: item.comment ? item.comment : "-",
      });
    }

    // download excel
    res.setHeader("Content-Type", "application/vnd.openxmlformats");
    res.setHeader("Content-Disposition", `attachment; filename=${fileName}.xlsx`);

    await workbook.xlsx.write(res)
      .then(() => {
        res.end();
      });

  }

  @HandleExceptions()
  public static async exportProjectTimeLogs(req: IWorkLenzRequest, res: IWorkLenzResponse) {
    // A custom range arrives in the query string as "from,to".
    const requested = typeof req.query.date_range === "string"
      ? (req.query.date_range ? req.query.date_range.split(",") : [])
      : req.query.date_range;
    // An unreadable range would otherwise leave the export without any date filter.
    const rangeError = validateReportingRequestShape({ date_range: requested });
    if (rangeError) {
      return res.status(400).send(new ServerResponse(false, null, rangeError));
    }

    const userTimezone = req.user?.id ? await this.getUserTimezone(req.user.id) : "UTC";
    const duration = (req.query.duration as string) || DATE_RANGES.LAST_WEEK;
    // Resolved once, so the heading names the days the rows were read for even across midnight.
    const period = resolveReportingDateRange(duration, requested, userTimezone);
    const dateRange = period ? [period.from, period.to] : [];
    const { from, to } = reportingPeriodLabel(duration, dateRange, userTimezone);
    const approval = await resolveReportApproval(req);
    const label = approval.scope ? APPROVED_ONLY_LABEL : "";
    const result = await this.getProjectTimeLogs(req.query.id as string, duration, dateRange, userTimezone, countedFilter(approval));

    const exportDate = reportingExportDate(userTimezone);
    const fileName = `${req.query.project_name} Time Logs - ${exportDate}${label ? ` - ${label}` : ""}`;
    const workbook = new Excel.Workbook();

    const sheet = workbook.addWorksheet("Time Logs");

    sheet.columns = [
      { header: "Date", key: "date", width: 30 },
      { header: "Log", key: "log", width: 120 },
    ];

    sheet.getCell("A1").value = `${label ? `${label} - ` : ""}Time Logs from ${req.query.project_name}`;
    sheet.mergeCells("A1:O1");
    sheet.getCell("A1").alignment = { horizontal: "center" };
    sheet.getCell("A1").style.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "D9D9D9" } };
    sheet.getCell("A1").font = { size: 16 };

    sheet.getCell("A2").value = `Exported on : ${exportDate}`;
    sheet.mergeCells("A2:O2");
    sheet.getCell("A2").alignment = { horizontal: "center" };
    sheet.getCell("A2").style.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "F2F2F2" } };
    sheet.getCell("A2").font = { size: 12 };

    sheet.getCell("A3").value = `From : ${from} To : ${to}`;
    sheet.mergeCells("A3:D3");

    sheet.getRow(4).values = ["Date", "Log"];
    sheet.getRow(4).font = { bold: true };

    for (const row of result) {
      for (const log of row.logs) {
        sheet.addRow({
          date: row.log_day,
          log: `${log.user_name} logged ${log.time_spent_string} for ${log.task_name}`
        });
      }
    }

    res.setHeader("Content-Type", "application/vnd.openxmlformats");
    res.setHeader("Content-Disposition", `attachment; filename=${fileName}.xlsx`);

    await workbook.xlsx.write(res)
      .then(() => {
        res.end();
      });

  }

  private static async getProjectTimeLogs(projectId: string, duration: string, dateRange: string[], userTimezone: string, approved: ApprovedTimeFilter | null = null) {
    const { clause: durationClause, params: durationParams } = this.getDateRangeClause(duration, dateRange, 2, userTimezone);

    const values: unknown[] = [projectId, ...durationParams];
    const counted = approvedTimeSql(approved, values, "task_work_log.user_id", "task_work_log.created_at");

    const q = `SELECT
                      (SELECT name FROM projects WHERE projects.id = $1) AS project_name,
                      (SELECT key FROM projects WHERE projects.id = $1) AS project_key,
                      (SELECT task_no FROM tasks WHERE tasks.id = task_work_log.task_id) AS task_key_num,
                      (SELECT name FROM tasks WHERE tasks.id = task_work_log.task_id) AS task_name,
                      task_work_log.time_spent,
                      (SELECT name FROM users WHERE users.id = task_work_log.user_id) AS user_name,
                      (SELECT email FROM users WHERE users.id = task_work_log.user_id) AS user_email,
                      (SELECT avatar_url FROM users WHERE users.id = task_work_log.user_id) AS avatar_url,
                      task_work_log.created_at
                  FROM task_work_log
                  WHERE
                      task_id IN (select id from tasks WHERE project_id = $1)
                      ${durationClause}${counted}
                  ORDER BY task_work_log.created_at DESC`;

    const result = await db.query(q, values);

    const formattedResult = await this.formatLog(result.rows);

    return groupByViewerDay<any>(formattedResult, userTimezone);
  }

  private static async formatLog(result: any[]) {

    result.forEach((row) => {
      const duration = moment.duration(row.time_spent, "seconds");
      row.time_spent_string = this.formatDuration(duration);
      row.task_key = `${row.project_key}-${row.task_key_num}`;
    });

    return result;
  }

  private static formatDuration(duration: moment.Duration) {
    const empty = "0h 0m";
    let format = "";

    if (duration.asMilliseconds() === 0) return empty;

    const h = ~~(duration.asHours());
    const m = duration.minutes();
    const s = duration.seconds();

    if (h === 0 && s > 0) {
      format = `${m}m ${s}s`;
    } else if (h > 0 && s === 0) {
      format = `${h}h ${m}m`;
    } else if (h > 0 && s > 0) {
      format = `${h}h ${m}m ${s}s`;
    } else {
      format = `${h}h ${m}m`;
    }

    return format;
  }

}
