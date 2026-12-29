import {IWorkLenzRequest} from "../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../interfaces/worklenz-response";
import {PriorityColorCodes, TASK_STATUS_COLOR_ALPHA} from "../shared/constants";

import db from "../config/db";
import {ServerResponse} from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import {formatDuration, getColor} from "../shared/utils";
import moment from "moment";
import {
  countedFilter,
  getProjectExclusions,
  reportResponse,
  resolveReportApproval,
} from "../services/timesheets/approved-time.service";
import {approvedTimeSql} from "../shared/approved-time-filter";

/** Appends the excluded logs to a report function's arguments; adds nothing while unfiltered. */
const excludedArgument = (values: unknown[], excludedLogIds: string[] | null): string =>
  excludedLogIds ? `, $${values.push(excludedLogIds)}` : "";

/**
 * Project Insights / Overview dashboard APIs.
 *
 * TVR-18 / TVR-1: intentionally does NOT apply `restrict_tasks_to_assignee`.
 * Insights/Overview dashboards are out of scope this pass — see
 * `ASSIGNEE_SCOPE_EXCLUDED_SURFACES` in shared/assignee-task-scope.ts.
 */
export default class ProjectInsightsController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async getById(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const approval = await resolveReportApproval(req);
    const {excludedLogIds, pendingSeconds} = await getProjectExclusions(approval, {projectId: req.params.id, includeArchived: archived === "true"});

    const values: unknown[] = [req.params.id, archived === "true"];
    const q = `SELECT get_project_overview_data($1, $2${excludedArgument(values, excludedLogIds)}) AS overview;`;
    const result = await db.query(q, values);
    const [data] = result.rows;

    const {total_minutes_sum, time_spent_sum} = data.overview;

    const totalMinutes = moment.duration(total_minutes_sum, "minutes");
    const totalSeconds = moment.duration(time_spent_sum, "seconds");

    data.overview.total_estimated_hours_string = formatDuration(totalMinutes);
    data.overview.total_logged_hours_string = formatDuration(totalSeconds);

    data.overview.overlogged_hours = formatDuration(totalMinutes.subtract(totalSeconds));

    return res.status(200).send(reportResponse(data.overview, approval, pendingSeconds));
  }

  public static async getMemberInsightsByProjectId(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const q = `SELECT get_project_member_insights($1, $2) AS overview;`;
    const result = await db.query(q, [req.params.id, archived === "true"]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data.overview));
  }

  @HandleExceptions()
  public static async getLastUpdatedtasks(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { archived } = req.query;
    const resolvedLimit = Number(req.params.limit ?? req.query.limit ?? 20);
    const resolvedOffset = Number(req.params.offset ?? req.query.offset ?? 0);

    const limit = Number.isFinite(resolvedLimit) && resolvedLimit > 0 ? Math.min(resolvedLimit, 100) : 20;
    const offset = Number.isFinite(resolvedOffset) && resolvedOffset >= 0 ? resolvedOffset : 0;
    const includeArchived = archived === "true";

    const countQ = `SELECT COUNT(*) FROM tasks WHERE project_id = $1 AND CASE WHEN ($2 IS TRUE) THEN project_id IS NOT NULL ELSE archived IS FALSE END;`;
    const countResult = await db.query(countQ, [req.params.id, includeArchived]);
    const total = parseInt(countResult.rows[0]?.count || "0", 10);

    const q = `SELECT get_last_updated_tasks_by_project($1, $2, $3, $4) AS last_updated;`;
    const result = await db.query(q, [req.params.id, limit, offset, includeArchived]);
    const [data] = result.rows;

    const tasks = Array.isArray(data?.last_updated) ? data.last_updated : [];
    for (const task of tasks) {
      task.status_color = task.status_color + TASK_STATUS_COLOR_ALPHA;
      task.status_name = task.status_name || task.status;
      task.status = task.status || task.status_name;
    }

    return res.status(200).send(new ServerResponse(true, { tasks, total }));
  }


  @HandleExceptions()
  public static async getProjectLogs(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `SELECT description, created_at
               FROM project_logs
               WHERE project_id = $1
               ORDER BY created_at DESC
               LIMIT $2 OFFSET $3;`;
    const result = await db.query(q, [req.params.id, 10, 0]);
    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async getStatusOverview(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const q = `
      SELECT task_statuses.id,
             task_statuses.name,
             stsc.color_code
      FROM task_statuses
             INNER JOIN sys_task_status_categories stsc ON task_statuses.category_id = stsc.id
      WHERE project_id = $1
        AND team_id = $2
      ORDER BY task_statuses.sort_order;`;
    const status = await db.query(q, [req.params.id, req.user?.team_id]);
    const statusCounts = [];

    for (const element of status.rows) {
      const q = `SELECT COUNT(*)
                 FROM tasks
                 WHERE status_id = $1
                   AND CASE
                         WHEN ($2 IS TRUE) THEN project_id IS NOT NULL
                         ELSE archived IS FALSE END;`;
      const count = await db.query(q, [element.id, archived === "true"]);
      const [data] = count.rows;
      statusCounts.push({name: element.name, color: element.color_code, y: parseInt(data.count)});
      element.status_color = element.status_color + TASK_STATUS_COLOR_ALPHA;
    }

    return res.status(200).send(new ServerResponse(true, statusCounts || []));
  }

  @HandleExceptions()
  public static async getPriorityOverview(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const q = `SELECT id, name, value
               FROM task_priorities
               ORDER BY value;`;
    const result = await db.query(q, []);
    for (const item of result.rows)
      item.color_code = PriorityColorCodes[item.value] || PriorityColorCodes["0"];

    const statusCounts = [];

    for (const element of result.rows) {
      const q = `SELECT COUNT(*)
                 FROM tasks
                 WHERE priority_id = $1
                   AND CASE
                         WHEN ($3 IS TRUE) THEN project_id IS NOT NULL
                         ELSE archived IS FALSE END
                   AND project_id = $2;`;
      const count = await db.query(q, [element.id, req.params.id, archived === "true"]);
      const [data] = count.rows;
      statusCounts.push({name: element.name, color: element.color_code, data: [parseInt(data.count)]});
    }

    return res.status(200).send(new ServerResponse(true, statusCounts || []));
  }

  @HandleExceptions()
  public static async getOverdueTasks(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const q = `
      SELECT id,
             name,
             status_id AS status,
             end_date,
             priority_id AS priority,
             (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status_name,
             updated_at,
             NOW()::DATE - end_date::DATE AS days_overdue,
             (SELECT color_code
              FROM sys_task_status_categories
              WHERE id = (SELECT category_id FROM task_statuses WHERE id = status_id)) AS status_color
      FROM tasks
      WHERE project_id = $1
        AND end_date::DATE < NOW()::DATE
        AND CASE
              WHEN ($2 IS TRUE) THEN project_id IS NOT NULL
              ELSE archived IS FALSE END
        AND status_id IN (SELECT id
                          FROM task_statuses
                          WHERE project_id = $1
                            AND category_id IN
                                (SELECT id
                                 FROM sys_task_status_categories
                                 WHERE sys_task_status_categories.is_done IS FALSE));
    `;
    const result = await db.query(q, [req.params.id, archived]);

    for (const element of result.rows) {
      element.status_color = element.status_color + TASK_STATUS_COLOR_ALPHA;
    }

    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async getTasksFinishedEarly(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const q = `
      SELECT id,
             name,
             status_id AS status,
             end_date,
             priority_id AS priority,
             (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status_name,
             updated_at,
             completed_at,
             (SELECT color_code
              FROM sys_task_status_categories
              WHERE id = (SELECT category_id FROM task_statuses WHERE id = status_id)) AS status_color
      FROM tasks
      WHERE project_id = $1
        AND completed_at::DATE < end_date::DATE
        AND CASE
              WHEN ($2 IS TRUE) THEN project_id IS NOT NULL
              ELSE archived IS FALSE END
        AND status_id IN (SELECT id
                          FROM task_statuses
                          WHERE project_id = $1
                            AND category_id IN
                                (SELECT id
                                 FROM sys_task_status_categories
                                 WHERE sys_task_status_categories.is_done IS TRUE));
    `;
    const result = await db.query(q, [req.params.id, archived]);

    for (const element of result.rows) {
      element.status_color = element.status_color + TASK_STATUS_COLOR_ALPHA;
    }

    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async getTasksFinishedLate(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const q = `
      SELECT id,
             name,
             status_id AS status,
             end_date,
             priority_id AS priority,
             (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status_name,
             updated_at,
             completed_at,
             (SELECT color_code
              FROM sys_task_status_categories
              WHERE id = (SELECT category_id FROM task_statuses WHERE id = status_id)) AS status_color
      FROM tasks
      WHERE project_id = $1
        AND completed_at::DATE > end_date::DATE
        AND CASE
              WHEN ($2 IS TRUE) THEN project_id IS NOT NULL
              ELSE archived IS FALSE END
        AND status_id IN (SELECT id
                          FROM task_statuses
                          WHERE project_id = $1
                            AND category_id IN
                                (SELECT id
                                 FROM sys_task_status_categories
                                 WHERE sys_task_status_categories.is_done IS TRUE));
    `;
    const result = await db.query(q, [req.params.id, archived]);

    for (const element of result.rows) {
      element.status_color = element.status_color + TASK_STATUS_COLOR_ALPHA;
    }

    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async getTasksByProjectMember(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {member_id, project_id, archived} = req.body;
    const approval = await resolveReportApproval(req);
    const {excludedLogIds, pendingSeconds} = await getProjectExclusions(approval, {projectId: project_id || null, includeArchived: archived === true || archived === "true", assigneeId: member_id || null});

    const values: unknown[] = [project_id || null, member_id || null, archived];
    const q = `SELECT get_tasks_by_project_member($1, $2, $3${excludedArgument(values, excludedLogIds)})`;
    const result = await db.query(q, values);
    const [data] = result.rows;

    for (const element of data.get_tasks_by_project_member) {
      element.status_color = element.status_color + TASK_STATUS_COLOR_ALPHA;
      element.total_minutes = formatDuration(moment.duration(~~(element.total_minutes), "minutes"));
      element.overlogged_time = formatDuration(moment.duration(element.overlogged_time, "seconds"));
    }

    return res.status(200).send(reportResponse(data.get_tasks_by_project_member || [], approval, pendingSeconds));
  }

  @HandleExceptions()
  public static async getProjectDeadlineStats(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    const approval = await resolveReportApproval(req);
    const {excludedLogIds, pendingSeconds} = await getProjectExclusions(approval, {projectId: req.params.id || null, includeArchived: archived === "true"});

    const values: unknown[] = [req.params.id || null, archived === "true"];
    const q = `SELECT get_project_deadline_tasks($1, $2${excludedArgument(values, excludedLogIds)});`;
    const result = await db.query(q, values);
    const [data] = result.rows;

    const deadline = data?.get_project_deadline_tasks ?? {};

    if (Array.isArray(deadline.tasks)) {
      for (const task of deadline.tasks) {
        task.status_color = task.status_color + TASK_STATUS_COLOR_ALPHA;
        task.status_name = task.status_name || task.status;
        task.status = task.status || task.status_name;
      }
    }

    const logged_hours = deadline.deadline_logged_hours || 0; // in seconds
    deadline.deadline_logged_hours_string = formatDuration(moment.duration(logged_hours, "seconds"));

    return res.status(200).send(reportResponse(deadline, approval, pendingSeconds));
  }


  @HandleExceptions()
  public static async getOverloggedTasksByProject(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;

    /**
     SELECT id,
     name,
     status_id AS status,
     (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status_name,
     end_date,
     priority_id AS priority,
     updated_at,
     ((SELECT SUM(time_spent) FROM task_work_log WHERE task_id = tasks.id) - total_minutes) AS overlogged_time,
     (SELECT color_code
     FROM sys_task_status_categories
     WHERE id = (SELECT category_id FROM task_statuses WHERE id = status_id)) AS status_color,
     (SELECT get_task_assignees(tasks.id)) AS assignees
     FROM tasks
     WHERE project_id = $1
     AND CASE
     WHEN ($2 IS TRUE) THEN project_id IS NOT NULL
     ELSE archived IS FALSE END
     AND total_minutes < (SELECT SUM(time_spent) FROM task_work_log WHERE task_id = tasks.id);
     */
    const approval = await resolveReportApproval(req);
    const {pendingSeconds} = await getProjectExclusions(approval, {projectId: req.params.id || null, includeArchived: archived === "true"});
    const values: unknown[] = [req.params.id || null, archived];
    const counted = countedFilter(approval);
    // Filtered, the logs are narrowed to the project first, so the rules run on its rows only.
    const onlyCounted = counted
      ? ` WHERE task_id IN (SELECT id FROM tasks WHERE project_id = $1)${approvedTimeSql(counted, values, "task_work_log.user_id", "task_work_log.created_at")}`
      : "";

    const q = `
      WITH work_log AS (SELECT task_id, SUM(time_spent) AS total_time_spent
                        FROM task_work_log${onlyCounted}
                        GROUP BY task_id)
      SELECT id,
             name,
             status_id AS status,
             (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status_name,
             end_date,
             priority_id AS priority,
             updated_at,
             (work_log.total_time_spent - (total_minutes * 60)) AS overlogged_time,
             (SELECT color_code
              FROM sys_task_status_categories
              WHERE id = (SELECT category_id FROM task_statuses WHERE id = status_id)) AS status_color,
             (SELECT get_task_assignees(tasks.id)) AS assignees
      FROM tasks
             JOIN work_log ON work_log.task_id = tasks.id
      WHERE project_id = $1 AND total_minutes <> 0 AND (total_minutes * 60) <> work_log.total_time_spent
        AND CASE
              WHEN ($2 IS TRUE) THEN project_id IS NOT NULL
              ELSE archived IS FALSE END
        AND total_minutes < work_log.total_time_spent;
    `;

    const result = await db.query(q, values);

    for (const task of result.rows) {
      task.overlogged_time_string = formatDuration(moment.duration(task.overlogged_time, "seconds"));
      task.assignees.map((a: any) => a.color_code = getColor(a.name));
      task.names = this.createTagList(task.assignees);
      task.status_color = task.status_color + TASK_STATUS_COLOR_ALPHA;
    }

    return res.status(200).send(reportResponse(result.rows || [], approval, pendingSeconds));
  }
}
