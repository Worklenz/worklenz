import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { getColor } from "../shared/utils";
import moment from "moment";
import {
  buildAssigneeScopeFilter,
  resolveAssigneeTaskScope,
} from "../shared/assignee-task-scope";
import {
  prepareRoadmapExport,
  roadmapContentDisposition,
  roadmapExportFileName,
} from "../services/roadmap/roadmap-export";
import { RoadmapExportBusyError, runRoadmapExport } from "../services/roadmap/roadmap-export-runner";
import { parseRoadmapCalendarDate } from "../services/roadmap/roadmap-date";

export default class GanttController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async getPhaseLabel(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `SELECT phase_label
        FROM projects
        WHERE id = $1;`;
    const result = await db.query(q, [req.query.project_id]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `SELECT id AS "TaskID",
       name AS "TaskName",
       start_date AS "StartDate",
       end_date AS "EndDate",
       (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status,
       (SELECT color_code
        FROM sys_task_status_categories
        WHERE id = (SELECT category_id FROM task_statuses WHERE id = tasks.status_id)),
       (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(rec))), '[]'::JSON)
        FROM (SELECT id AS "TaskID",
                     name AS "TaskName",
                     start_date AS "StartDate",
                     end_date AS "EndDate",
                     (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status,
                     (SELECT color_code
                      FROM sys_task_status_categories
                      WHERE id = (SELECT category_id FROM task_statuses WHERE id = tasks.status_id))
              FROM tasks t
              WHERE t.parent_task_id = tasks.id) rec) AS subtasks
        FROM tasks
        WHERE archived IS FALSE
          AND project_id = $1
          AND parent_task_id IS NULL
        ORDER BY roadmap_sort_order, created_at DESC;`;
    const result = await db.query(q, [req.query.project_id]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getPhasesByProject(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `SELECT name AS label,
       (SELECT MIN(start_date)
        FROM tasks
        WHERE id IN (SELECT task_id FROM task_phase WHERE phase_id = project_phases.id)) as day
      FROM project_phases
      WHERE project_id = $1;`;
    const result = await db.query(q, [req.params.id]);
    for (const phase of result.rows) {
      phase.day = new Date(phase.day);
    }
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getWorkload(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `SELECT pm.id AS "TaskID",
       tmiv.team_member_id,
       name AS "TaskName",
       avatar_url,
       email,
       TRUE as project_member,
       (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(rec))), '[]'::JSON)
        FROM (SELECT id AS "TaskID",
                     name AS "TaskName",
                     start_date AS "StartDate",
                     end_date AS "EndDate"
              FROM tasks
                       INNER JOIN tasks_assignees ta ON tasks.id = ta.task_id
              WHERE archived IS FALSE
                AND project_id = pm.project_id
                AND ta.team_member_id = tmiv.team_member_id
              ORDER BY roadmap_sort_order, start_date DESC) rec) AS subtasks
      FROM project_members pm
              INNER JOIN team_member_info_view tmiv ON pm.team_member_id = tmiv.team_member_id
      WHERE project_id = $1
      ORDER BY tmiv.name;`;
    const result = await db.query(q, [req.query.project_id]);

    for (const member of result.rows) {
      member.color_code = getColor(member.TaskName);
    }
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getRoadmapTasks(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const projectId = req.query.project_id as string;

    // Roadmap shares the same per-grouping sort columns Task List/Board already
    // use (see update_task_sort_orders_bulk) so reordering a task in either view
    // is reflected in both — order by whichever column matches the grouping
    // currently active in the Roadmap UI. Whitelisted lookup, not string
    // interpolation of the raw query param, since this feeds directly into the
    // SQL text.
    const sortColumnByGroupBy: Record<string, string> = {
      phase: "t.phase_sort_order",
      status: "t.status_sort_order",
      priority: "t.priority_sort_order",
    };
    const sortColumn = sortColumnByGroupBy[req.query.group_by as string] || "t.phase_sort_order";

    const assigneeScope = await resolveAssigneeTaskScope(
      req.user?.id,
      projectId,
      req.user
    );
    const scopeFilter = buildAssigneeScopeFilter(assigneeScope, "t.id", 2);
    const queryParams: unknown[] = [projectId];
    if (scopeFilter.params.length > 0) {
      queryParams.push(...scopeFilter.params);
    }

    const q = `
      SELECT 
        t.id,
        t.name,
        t.start_date,
        t.end_date,
        t.done,
        t.roadmap_sort_order,
        t.parent_task_id,
        CASE WHEN t.done THEN 100 ELSE 0 END as progress,
        ts.name as status_name,
        COALESCE(ts.color_code, tsc.color_code, '#1890ff') as status_color,
        tp.name as priority_name,
        tp.value as priority_value,
        tp.color_code as priority_color,
        (
          SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(assignee_info))), '[]'::JSON)
          FROM (
            SELECT 
              tm.id as team_member_id,
              u.name as assignee_name,
              u.avatar_url
            FROM tasks_assignees ta
            JOIN team_members tm ON ta.team_member_id = tm.id
            JOIN users u ON tm.user_id = u.id
            WHERE ta.task_id = t.id
          ) assignee_info
        ) as assignees,
        (
          SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(phase_info))), '[]'::JSON)
          FROM (
            SELECT 
              pp.id as phase_id,
              pp.name as phase_name,
              pp.color_code as phase_color
            FROM task_phase tp
            JOIN project_phases pp ON tp.phase_id = pp.id
            WHERE tp.task_id = t.id
          ) phase_info
        ) as phases,
        (
          SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(dependency_info))), '[]'::JSON)
          FROM (
            SELECT 
              td.id,
              td.related_task_id,
              td.dependency_type,
              rt.name as related_task_name
            FROM task_dependencies td
            JOIN tasks rt ON td.related_task_id = rt.id
            WHERE td.task_id = t.id
          ) dependency_info
        ) as dependencies
      FROM tasks t
      LEFT JOIN task_statuses ts ON t.status_id = ts.id
      LEFT JOIN sys_task_status_categories tsc ON ts.category_id = tsc.id
      LEFT JOIN task_priorities tp ON t.priority_id = tp.id
      WHERE t.project_id = $1
        AND t.archived = FALSE
        AND t.parent_task_id IS NULL
        ${scopeFilter.clause ? `AND ${scopeFilter.clause}` : ""}
      ORDER BY ${sortColumn}, t.created_at;
    `;
    
    const result = await db.query(q, queryParams);

    // Fetch subtasks for all parent tasks in a single batched query instead of
    // one query per parent (that N+1 pattern made load time scale linearly
    // with task count), then group them back onto their parent in JS.
    for (const task of result.rows) {
      task.subtasks = [];
    }

    if (result.rows.length > 0) {
      const parentIds = result.rows.map(task => task.id);
      const subtaskParams: unknown[] = [parentIds];
      const subtaskScopeFilter = buildAssigneeScopeFilter(assigneeScope, "tasks.id", 2);
      if (subtaskScopeFilter.params.length > 0) {
        subtaskParams.push(...subtaskScopeFilter.params);
      }

      const subtasksQuery = `
        SELECT
          tasks.id,
          tasks.name,
          tasks.start_date,
          tasks.end_date,
          tasks.done,
          tasks.roadmap_sort_order,
          tasks.parent_task_id,
          CASE WHEN tasks.done THEN 100 ELSE 0 END as progress,
          sts.name as status_name,
          spr.name as priority_name,
          (
            SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(assignee_info))), '[]'::JSON)
            FROM (
              SELECT
                tm.id as team_member_id,
                u.name as assignee_name,
                u.avatar_url
              FROM tasks_assignees ta
              JOIN team_members tm ON ta.team_member_id = tm.id
              JOIN users u ON tm.user_id = u.id
              WHERE ta.task_id = tasks.id
            ) assignee_info
          ) as assignees,
          (
            SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(phase_info))), '[]'::JSON)
            FROM (
              SELECT 
                pp.id as phase_id,
                pp.name as phase_name,
                pp.color_code as phase_color
              FROM task_phase tp
              JOIN project_phases pp ON tp.phase_id = pp.id
              WHERE tp.task_id = tasks.id
            ) phase_info
          ) as phases
        FROM tasks
        LEFT JOIN task_statuses sts ON tasks.status_id = sts.id
        LEFT JOIN task_priorities spr ON tasks.priority_id = spr.id
        WHERE tasks.parent_task_id = ANY($1::uuid[])
          AND tasks.archived = FALSE
          ${subtaskScopeFilter.clause ? `AND ${subtaskScopeFilter.clause}` : ""}
        ORDER BY COALESCE(tasks.roadmap_sort_order, tasks.sort_order, 0), tasks.created_at;
      `;

      const subtasksResult = await db.query(subtasksQuery, subtaskParams);
      const subtasksByParentId = new Map<string, any[]>();
      for (const subtask of subtasksResult.rows) {
        const siblings = subtasksByParentId.get(subtask.parent_task_id) || [];
        siblings.push(subtask);
        subtasksByParentId.set(subtask.parent_task_id, siblings);
      }

      for (const task of result.rows) {
        task.subtasks = subtasksByParentId.get(task.id) || [];
      }
    }

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getProjectPhases(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const projectId = req.query.project_id as string;

    // TVR-15: phase totals / progress % must use the same assignee-visible subset
    // as roadmap tasks (not every task in the phase).
    const assigneeScope = await resolveAssigneeTaskScope(
      req.user?.id,
      projectId,
      req.user
    );
    const scopeFilter = buildAssigneeScopeFilter(assigneeScope, "t.id", 2);
    const queryParams: unknown[] = [projectId];
    if (scopeFilter.params.length > 0) {
      queryParams.push(...scopeFilter.params);
    }
    
    // Single grouped pass instead of 4 correlated per-phase subqueries: one
    // LEFT JOIN chain computed once, with conditional aggregation for each
    // status-category bucket. project_phases.id is the primary key, so the
    // other pp.* columns are functionally dependent and don't need to be in
    // GROUP BY (standard Postgres behavior).
    const q = `
      SELECT
        pp.id,
        pp.name,
        pp.color_code,
        pp.start_date,
        pp.end_date,
        pp.sort_index,
        COUNT(CASE WHEN stsc.is_todo = TRUE THEN 1 END) as todo_count,
        COUNT(CASE WHEN stsc.is_doing = TRUE THEN 1 END) as doing_count,
        COUNT(CASE WHEN stsc.is_done = TRUE THEN 1 END) as done_count,
        COUNT(t.id) as total_count
      FROM project_phases pp
      LEFT JOIN task_phase tp ON tp.phase_id = pp.id
      LEFT JOIN tasks t ON t.id = tp.task_id
        AND t.archived = FALSE
        AND (${scopeFilter.clause || "TRUE"})
      LEFT JOIN task_statuses ts ON t.status_id = ts.id
      LEFT JOIN sys_task_status_categories stsc ON ts.category_id = stsc.id
      WHERE pp.project_id = $1
      GROUP BY pp.id
      ORDER BY pp.sort_index DESC, pp.created_at DESC;
    `;
    
    const result = await db.query(q, queryParams);
    
    // Calculate progress percentages for each phase
    const phasesWithProgress = result.rows.map(phase => {
      const total = parseInt(phase.total_count) || 0;
      const todoCount = parseInt(phase.todo_count) || 0;
      const doingCount = parseInt(phase.doing_count) || 0;
      const doneCount = parseInt(phase.done_count) || 0;
      
      return {
        id: phase.id,
        name: phase.name,
        color_code: phase.color_code,
        start_date: phase.start_date,
        end_date: phase.end_date,
        sort_index: phase.sort_index,
        todo_count: todoCount,
        doing_count: doingCount,
        done_count: doneCount,
        // Calculate progress percentages
        todo_progress: total > 0 ? Math.round((todoCount / total) * 100) : 0,
        doing_progress: total > 0 ? Math.round((doingCount / total) * 100) : 0,
        done_progress: total > 0 ? Math.round((doneCount / total) * 100) : 0,
        total_tasks: total,
        assignee_scope_active: assigneeScope.applyFilter,
      };
    });
    
    return res.status(200).send(new ServerResponse(true, phasesWithProgress));
  }

  @HandleExceptions()
  public static async getRoadmapGroupDates(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const projectId = req.query.project_id as string;
    const groupType = req.query.group_type as string;

    if (groupType !== "status" && groupType !== "priority") {
      return res.status(400).send(new ServerResponse(false, null, "A valid roadmap group type is required"));
    }

    const result = await db.query(
      `SELECT group_type, group_id, start_date, end_date
       FROM project_roadmap_group_dates
       WHERE project_id = $1 AND group_type = $2;`,
      [projectId, groupType],
    );

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async updateRoadmapGroupDates(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { project_id, group_type, group_id, start_date, end_date } = req.body;
    const hasStartDate = Object.prototype.hasOwnProperty.call(req.body, "start_date");
    const hasEndDate = Object.prototype.hasOwnProperty.call(req.body, "end_date");

    if (
      !project_id ||
      !group_id ||
      (group_type !== "status" && group_type !== "priority") ||
      (!hasStartDate && !hasEndDate)
    ) {
      return res.status(400).send(new ServerResponse(false, null, "Project and roadmap group information are required"));
    }

    const isValidProvidedDate = (provided: boolean, value: unknown): boolean =>
      !provided || value === null || parseRoadmapCalendarDate(value) !== null;
    if (!isValidProvidedDate(hasStartDate, start_date) || !isValidProvidedDate(hasEndDate, end_date)) {
      return res.status(400).send(new ServerResponse(false, null, "Roadmap group dates must use YYYY-MM-DD"));
    }

    const startTime = hasStartDate && start_date !== null ? parseRoadmapCalendarDate(start_date) : null;
    const endTime = hasEndDate && end_date !== null ? parseRoadmapCalendarDate(end_date) : null;
    if (
      hasStartDate &&
      hasEndDate &&
      startTime !== null &&
      endTime !== null &&
      startTime > endTime
    ) {
      return res.status(400).send(new ServerResponse(false, null, "Start date must be before or equal to end date"));
    }

    if (group_type === "status") {
      const statusResult = await db.query(
        `SELECT 1
         WHERE EXISTS (
           SELECT 1 FROM task_statuses
           WHERE (id::text = $1 OR LOWER(name) = LOWER($1)) AND project_id = $2
         ) OR EXISTS (
           SELECT 1 FROM sys_task_status_categories WHERE id::text = $1 OR LOWER(name) = LOWER($1)
         ) OR LOWER($1) IN ('todo', 'doing', 'done')
         LIMIT 1;`,
        [group_id, project_id],
      );
      if (statusResult.rows.length === 0) {
        return res.status(404).send(new ServerResponse(false, null, "Status group not found"));
      }
    } else if (!["0", "1", "2", "3"].includes(String(group_id))) {
      return res.status(404).send(new ServerResponse(false, null, "Priority group not found"));
    }

    const result = await db.query(
      `INSERT INTO project_roadmap_group_dates
         (project_id, group_type, group_id, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (project_id, group_type, group_id)
       DO UPDATE SET
         start_date = CASE WHEN $6 THEN EXCLUDED.start_date ELSE project_roadmap_group_dates.start_date END,
         end_date = CASE WHEN $7 THEN EXCLUDED.end_date ELSE project_roadmap_group_dates.end_date END,
         updated_at = CURRENT_TIMESTAMP
       WHERE (
         CASE WHEN $6 THEN EXCLUDED.start_date ELSE project_roadmap_group_dates.start_date END IS NULL OR
         CASE WHEN $7 THEN EXCLUDED.end_date ELSE project_roadmap_group_dates.end_date END IS NULL OR
         CASE WHEN $6 THEN EXCLUDED.start_date ELSE project_roadmap_group_dates.start_date END <=
         CASE WHEN $7 THEN EXCLUDED.end_date ELSE project_roadmap_group_dates.end_date END
       )
       RETURNING group_type, group_id, start_date, end_date;`,
      [
        project_id,
        group_type,
        String(group_id),
        hasStartDate ? start_date : null,
        hasEndDate ? end_date : null,
        hasStartDate,
        hasEndDate,
      ],
    );

    if (result.rows.length === 0) {
      return res.status(400).send(new ServerResponse(false, null, "Start date must be before or equal to end date"));
    }

    return res.status(200).send(new ServerResponse(true, result.rows[0]));
  }

  @HandleExceptions()
  public static async updateTaskDates(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { task_id, start_date, end_date } = req.body;
    
    const q = `
      UPDATE tasks 
      SET start_date = $2, end_date = $3, updated_at = NOW()
      WHERE id = $1
      RETURNING id, start_date, end_date;
    `;
    
    const result = await db.query(q, [task_id, start_date, end_date]);
    return res.status(200).send(new ServerResponse(true, result.rows[0]));
  }

  @HandleExceptions()
  public static async createTask(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { project_id, name, phase_id, start_date, end_date, priority_id, status_id } = req.body;
    
    if (!project_id || !name?.trim()) {
      return res.status(400).send(new ServerResponse(false, null, "Project ID and task name are required"));
    }

    // A status or phase from another project must never be linked to this task.
    if (status_id || phase_id) {
      const validation = await db.query(
        `SELECT
          ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM task_statuses WHERE id = $2 AND project_id = $1)) AS status_valid,
          ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM project_phases WHERE id = $3 AND project_id = $1)) AS phase_valid`,
        [project_id, status_id || null, phase_id || null],
      );
      if (!validation.rows[0]?.status_valid || !validation.rows[0]?.phase_valid) {
        return res.status(400).send(new ServerResponse(false, null, "Status and phase must belong to the project"));
      }
    }

    // Get default status if not provided
    let defaultStatusId = status_id;
    if (!defaultStatusId) {
      const statusQuery = `
        SELECT id FROM task_statuses 
        WHERE project_id = $1 
        ORDER BY sort_order ASC 
        LIMIT 1;
      `;
      const statusResult = await db.query(statusQuery, [project_id]);
      if (statusResult.rows.length > 0) {
        defaultStatusId = statusResult.rows[0].id;
      }
    }

    // Get next sort order for the new task (add to bottom)
    // Use roadmap_sort_order for gantt tasks since that's what the ordering query uses
    const sortOrderQuery = `
      SELECT COALESCE(MAX(COALESCE(roadmap_sort_order, sort_order, 0)), 0) + 1 as next_sort_order 
      FROM tasks 
      WHERE project_id = $1;
    `;
    const sortOrderResult = await db.query(sortOrderQuery, [project_id]);
    const nextSortOrder = sortOrderResult.rows[0]?.next_sort_order || 1;

    // Create the task
    const createTaskQuery = `
      INSERT INTO tasks (
        name, 
        project_id, 
        status_id,
        priority_id,
        start_date, 
        end_date, 
        roadmap_sort_order,
        sort_order,
        created_by,
        updated_by,
        created_at,
        updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $8, NOW(), NOW())
      RETURNING id, name, start_date, end_date, project_id;
    `;
    
    const taskResult = await db.query(createTaskQuery, [
      name.trim(),
      project_id,
      defaultStatusId,
      priority_id,
      start_date,
      end_date,
      nextSortOrder,
      req.user?.id
    ]);

    const createdTask = taskResult.rows[0];

    // Link task to phase if phase_id provided
    if (phase_id && createdTask.id) {
      const linkPhaseQuery = `
        INSERT INTO task_phase (task_id, phase_id) 
        VALUES ($1, $2)
        ON CONFLICT (task_id, phase_id) DO NOTHING;
      `;
      await db.query(linkPhaseQuery, [createdTask.id, phase_id]);
    }

    return res.status(200).send(new ServerResponse(true, createdTask));
  }

  @HandleExceptions()
  public static async createPhase(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { project_id, name, color_code, start_date, end_date } = req.body;
    
    if (!project_id || !name?.trim()) {
      return res.status(400).send(new ServerResponse(false, null, "Project ID and phase name are required"));
    }

    // Get next sort index
    const sortQuery = `
      SELECT COALESCE(MAX(sort_index), 0) + 1 as next_sort_index 
      FROM project_phases 
      WHERE project_id = $1;
    `;
    const sortResult = await db.query(sortQuery, [project_id]);
    const nextSortIndex = sortResult.rows[0]?.next_sort_index || 1;

    const createPhaseQuery = `
      INSERT INTO project_phases (
        name, 
        project_id, 
        color_code,
        start_date, 
        end_date,
        sort_index,
        created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
      RETURNING id, name, color_code, start_date, end_date, sort_index, project_id;
    `;
    
    const result = await db.query(createPhaseQuery, [
      name.trim(),
      project_id,
      color_code || getColor(),
      start_date,
      end_date,
      nextSortIndex
    ]);

    return res.status(200).send(new ServerResponse(true, result.rows[0]));
  }

  @HandleExceptions()
  public static async updatePhase(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { phase_id, project_id, name, color_code, start_date, end_date } = req.body;
    
    if (!phase_id || !project_id) {
      return res.status(400).send(new ServerResponse(false, null, "Phase ID and Project ID are required"));
    }

    // Build dynamic update query based on provided fields
    const updates: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    if (name !== undefined) {
      updates.push(`name = $${paramIndex++}`);
      values.push(name.trim());
    }

    if (color_code !== undefined) {
      updates.push(`color_code = $${paramIndex++}`);
      values.push(color_code);
    }

    if (start_date !== undefined) {
      updates.push(`start_date = $${paramIndex++}`);
      values.push(start_date);
    }

    if (end_date !== undefined) {
      updates.push(`end_date = $${paramIndex++}`);
      values.push(end_date);
    }

    // Add phase_id and project_id at the end for WHERE clause
    values.push(phase_id);
    values.push(project_id);

    const updateQuery = `
      UPDATE project_phases 
      SET ${updates.join(', ')}
      WHERE id = $${paramIndex} AND project_id = $${paramIndex + 1}
      RETURNING id, name, color_code, start_date, end_date, sort_index;
    `;
    
    const result = await db.query(updateQuery, values);

    if (result.rows.length === 0) {
      return res.status(404).send(new ServerResponse(false, null, "Phase not found"));
    }

    return res.status(200).send(new ServerResponse(true, result.rows[0]));
  }

  @HandleExceptions()
  public static async reorderPhases(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { project_id, phase_orders } = req.body;

    if (!project_id || !Array.isArray(phase_orders)) {
      return res.status(400).send(new ServerResponse(false, null, "Project ID and phase orders array are required"));
    }

    try {
      // Update each phase with its new sort_index
      for (const order of phase_orders) {
        const { phase_id, sort_index } = order;

        await db.query(
          `UPDATE project_phases SET sort_index = $1 WHERE id = $2 AND project_id = $3`,
          [sort_index, phase_id, project_id]
        );
      }

      return res.status(200).send(new ServerResponse(true, { message: "Phases reordered successfully" }));
    } catch (error) {
      console.error('Failed to reorder phases:', error);
      return res.status(500).send(new ServerResponse(false, null, "Failed to reorder phases"));
    }
  }

  @HandleExceptions()
  public static async exportRoadmap(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<void> {
    const prepared = prepareRoadmapExport(req.body);
    if (!prepared.ok) {
      res.status(400).send(new ServerResponse(false, null, prepared.message));
      return;
    }

    const projectId = req.body?.project_id as string;
    const projectResult = await db.query(`SELECT name FROM projects WHERE id = $1`, [projectId]);
    const projectName = projectResult.rows[0]?.name;
    if (!projectName) {
      res.status(404).send(new ServerResponse(false, null, "Project not found"));
      return;
    }

    const userId = req.user?.id;
    if (!userId) {
      res.status(401).send(new ServerResponse(false, null, "Authentication required"));
      return;
    }
    const exportedOn = moment().format("YYYY-MM-DD");
    const cancellation = new AbortController();
    const onClose = () => { if (!res.writableEnded) cancellation.abort(); };
    res.once("close", onClose);
    if (res.destroyed) cancellation.abort();
    let buffer: Buffer;
    try {
      buffer = await runRoadmapExport(userId, projectId, { projectName, exportedOn, export: prepared.value }, cancellation.signal);
    } catch (error) {
      if (cancellation.signal.aborted) return;
      if (error instanceof RoadmapExportBusyError) {
        res.setHeader("Retry-After", "5");
        res.status(429).send(new ServerResponse(false, null, "Roadmap export is busy. Please try again shortly."));
        return;
      }
      throw error;
    } finally {
      res.off("close", onClose);
    }

    const fileName = roadmapExportFileName(projectName, prepared.value.format, exportedOn);
    res.setHeader("Content-Type", prepared.value.format === "pdf"
      ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", roadmapContentDisposition(fileName));
    res.end(buffer);
  }
}
