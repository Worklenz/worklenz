import { PoolClient } from "pg";
import moment from "moment";

import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

import db from "../config/db";

import { ServerResponse } from "../models/server-response";
import { TASK_STATUS_COLOR_ALPHA, UNMAPPED } from "../shared/constants";
import { advanceBacklogIssuesToTodo } from "../shared/software-sprint-utils";
import {
  getDates,
  getMinMaxOfTaskDates,
  getMonthRange,
  getWeekRange,
} from "../shared/tasks-controller-utils";
import {
  getColor,
  getRandomColorCode,
  humanFileSize,
  log_error,
  toMinutes,
} from "../shared/utils";
import {
  buildMultiProjectAssigneeScopeClause,
  isAssigneeScopeReadonlyForTask,
  isAssigneeScopeSessionExempt,
} from "../shared/assignee-task-scope";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { NotificationsService } from "../services/notifications/notifications.service";
import { getTaskCompleteInfo } from "../socket.io/commands/on-quick-task";
import {
  getAssignees,
  getTeamMembers,
} from "../socket.io/commands/on-quick-assign-or-remove";
import TasksControllerV2 from "./tasks-controller-v2";
import { IO } from "../shared/io";
import { SocketEvents } from "../socket.io/events";
import TasksControllerBase from "./tasks-controller-base";
import { insertToActivityLogs } from "../services/activity-logs/activity-logs.service";
import { syncTaskDescriptionLinks } from "../shared/url-extractor";
import {
  IActivityLog,
  IActivityLogAttributeTypes,
  IActivityLogChangeType,
} from "../services/activity-logs/interfaces";
import { getKey, uploadBase64 } from "../shared/storage";
import { isRestrictedFromProPlanFeatures } from "../middlewares/subscription-middleware";
import { isEnforceMode, teamCanUseFeature } from "../shared/entitlements/gates";
import { actorFromSessionUser, logAuditEvent } from "../services/audit-log.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";

export default class TasksController extends TasksControllerBase {
  private static async getTaskDrawerCustomColumns(projectId: string | null) {
    if (!projectId) return [];

    const q = `
      WITH column_data AS (
        SELECT 
          cc.id,
          cc.key,
          cc.name,
          cc.field_type,
          cc.width,
          cc.is_visible,
          cc.created_at,
          cf.field_title,
          cf.number_type,
          cf.decimals,
          cf.label,
          cf.label_position,
          cf.preview_value,
          cf.expression,
          cf.first_numeric_column_key,
          cf.second_numeric_column_key,
          (
            SELECT json_agg(
              json_build_object(
                'selection_id', so.selection_id,
                'selection_name', so.selection_name,
                'selection_color', so.selection_color
              )
              ORDER BY so.selection_order
            )
            FROM cc_selection_options so
            WHERE so.column_id = cc.id
          ) as selections_list,
          (
            SELECT json_agg(
              json_build_object(
                'label_id', lo.label_id,
                'label_name', lo.label_name,
                'label_color', lo.label_color
              )
              ORDER BY lo.label_order
            )
            FROM cc_label_options lo
            WHERE lo.column_id = cc.id
          ) as labels_list
        FROM cc_custom_columns cc
        LEFT JOIN cc_column_configurations cf ON cf.column_id = cc.id
        WHERE cc.project_id = $1
      )
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'key', cd.key,
            'id', cd.id,
            'name', cd.name,
            'width', cd.width,
            'pinned', cd.is_visible,
            'custom_column', true,
            'custom_column_obj', json_build_object(
              'fieldType', cd.field_type,
              'fieldTitle', cd.field_title,
              'numberType', cd.number_type,
              'decimals', cd.decimals,
              'label', cd.label,
              'labelPosition', cd.label_position,
              'previewValue', cd.preview_value,
              'expression', cd.expression,
              'firstNumericColumnKey', cd.first_numeric_column_key,
              'secondNumericColumnKey', cd.second_numeric_column_key,
              'selectionsList', COALESCE(cd.selections_list, '[]'::json),
              'labelsList', COALESCE(cd.labels_list, '[]'::json)
            )
          )
          ORDER BY cd.created_at
        ),
        '[]'::json
      ) AS columns
      FROM column_data cd;
    `;

    const result = await db.query(q, [projectId]);
    return result.rows[0]?.columns || [];
  }

  private static async getTaskDrawerCustomColumnValues(
    taskId: string | null,
    projectId: string | null,
  ) {
    if (!taskId || !projectId) return {};

    const q = `
      SELECT COALESCE(
        jsonb_object_agg(custom_cols.key, custom_cols.value),
        '{}'::jsonb
      ) AS custom_column_values
      FROM (
        SELECT
          cc.key,
          CASE
            WHEN ccv.text_value IS NOT NULL THEN to_jsonb(ccv.text_value)
            WHEN ccv.number_value IS NOT NULL THEN to_jsonb(ccv.number_value)
            WHEN ccv.boolean_value IS NOT NULL THEN to_jsonb(ccv.boolean_value)
            WHEN ccv.date_value IS NOT NULL THEN to_jsonb(ccv.date_value)
            WHEN ccv.json_value IS NOT NULL THEN ccv.json_value
            ELSE NULL::jsonb
          END AS value
        FROM cc_column_values ccv
        JOIN cc_custom_columns cc ON ccv.column_id = cc.id
        WHERE ccv.task_id = $1
          AND cc.project_id = $2
      ) AS custom_cols
      WHERE custom_cols.value IS NOT NULL;
    `;

    const result = await db.query(q, [taskId, projectId]);
    return result.rows[0]?.custom_column_values || {};
  }

  private static notifyProjectUpdates(socketId: string, projectId: string, notifySender = true) {
    const event = SocketEvents.PROJECT_UPDATES_AVAILABLE.toString();
    // Room fan-out must not depend on resolving the sender socket — after a
    // reconnect users.socket_id / session socket_id can be stale while peers
    // are still correctly joined to the project room.
    if (notifySender && socketId) {
      IO.getSocketById(socketId)?.emit(event);
    }
    IO.emitToProjectRoom(projectId, event, undefined, {
      excludeSocketId: socketId || undefined,
    });
  }

  public static async uploadAttachment(
    attachments: any,
    teamId: string,
    userId: string,
  ) {
    try {
      const promises = attachments.map(async (attachment: any) => {
        const { file, file_name, project_id, size } = attachment;
        const type = file_name.split(".").pop();

        const q = `
        INSERT INTO task_attachments (name, task_id, team_id, project_id, uploaded_by, size, type)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, size, type, created_at;
      `;

        const result = await db.query(q, [
          file_name,
          null,
          teamId,
          project_id,
          userId,
          size,
          type,
        ]);

        const [data] = result.rows;
        if (!data?.id) return null;

        let uploadedUrl: string | null = null;
        try {
          uploadedUrl = await uploadBase64(
            file,
            getKey(teamId, project_id, data.id, data.type),
          );
        } catch (error) {
          log_error(error);
        }

        if (!uploadedUrl) {
          await db
            .query("DELETE FROM task_attachments WHERE id = $1;", [data.id])
            .catch(log_error);
          return null;
        }

        return data.id;
      });

      const attachmentIds = await Promise.all(promises);
      return attachmentIds.filter((id): id is string => Boolean(id));
    } catch (error) {
      log_error(error);
    }
  }

  @HandleExceptions()
  public static async create(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const userId = req.user?.id as string;
    const teamId = req.user?.team_id as string;

    // Check restrict_task_creation (Business Plan feature)
    const projectId = req.body.project_id;
    if (userId && projectId) {
      const restrictResult = await db.query(
        "SELECT is_task_creation_restricted($1, $2) AS restricted;",
        [userId, projectId]
      );
      if (restrictResult.rows[0]?.restricted === true) {
        return res.status(403).send(
          new ServerResponse(false, null, "Task creation is restricted. Please contact admin for access.")
        );
      }
    }

    // Check if user is trying to set billable and if they're restricted
    if (req.body.billable === true) {
      // Matrix: billable marking is available on every plan. Until ENTITLEMENTS_ENFORCE is on,
      // keep the legacy Pro/AppSumo restriction.
      const isRestricted = isEnforceMode()
        ? !(await teamCanUseFeature(teamId, "billable_marking"))
        : await isRestrictedFromProPlanFeatures(teamId);

      if (isRestricted) {
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              null,
              "Billable feature is not available for Pro Plan and AppSumo users. Please upgrade to Business plan to access this feature.",
            ),
          );
      }
    }

    if (req.body.attachments_raw) {
      req.body.attachments = await this.uploadAttachment(
        req.body.attachments_raw,
        teamId,
        userId,
      );
    }

    const q = `SELECT create_task($1) AS task;`;
    const result = await db.query(q, [JSON.stringify(req.body)]);
    const [data] = result.rows;

    for (const member of data?.task.assignees || []) {
      NotificationsService.createTaskUpdate(
        "ASSIGN",
        userId,
        data.task.task.id,
        member.user_id,
        member.team_id,
      );
    }

    if (data?.task?.task?.id) {
      try {
        const auditScopeResult = await db.query(
          `SELECT p.team_id, o.id AS organization_id
           FROM tasks t
           INNER JOIN projects p ON p.id = t.project_id
           INNER JOIN teams team ON team.id = p.team_id
           LEFT JOIN organizations o ON o.user_id = team.user_id
           WHERE t.id = $1;`,
          [data.task.task.id],
        );
        const auditScope = auditScopeResult.rows[0];

        if (auditScope?.organization_id && req.user) {
          logAuditEvent({
            organizationId: auditScope.organization_id,
            teamId: auditScope.team_id || null,
            actor: actorFromSessionUser(req.user),
            eventType: AUDIT_EVENT_TYPE.TASK_CREATED.id,
            description: `Created task "${req.body.name}"`,
          });
        }
      } catch (auditError) {
        log_error("Failed to determine task audit scope:", auditError);
      }
    }

    return res.status(200).send(new ServerResponse(true, data.task));
  }

  @HandleExceptions()
  public static async getGanttTasks(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT get_gantt_tasks($1) AS gantt_tasks;`;
    const result = await db.query(q, [req.user?.id ?? null]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data.gantt_tasks));
  }

  private static sendAssignmentNotifications(task: any, userId: string) {
    const newMembers = task.new_assignees.filter((member1: any) => {
      return !task.old_assignees.some((member2: any) => {
        return member1.team_member_id === member2.team_member_id;
      });
    });
    const removedMembers = task.old_assignees.filter((member1: any) => {
      return !task.new_assignees.some((member2: any) => {
        return member1.team_member_id === member2.team_member_id;
      });
    });

    for (const member of newMembers) {
      NotificationsService.createTaskUpdate(
        "ASSIGN",
        userId,
        task.id,
        member.user_id,
        member.team_id,
      );
    }

    for (const member of removedMembers) {
      NotificationsService.createTaskUpdate(
        "UNASSIGN",
        userId,
        task.id,
        member.user_id,
        member.team_id,
      );
    }
  }

  public static async notifyStatusChange(
    userId: string,
    taskId: string,
    statusId: string,
  ) {
    try {
      const change = await this.applyStatusChange(db, userId, taskId, statusId);
      this.publishStatusChange(userId, taskId, change);
    } catch (error) {
      log_error(error);
    }
  }

  private static async applyStatusChange(
    queryable: { query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> },
    userId: string,
    taskId: string,
    statusId: string,
  ) {
    const q = "SELECT handle_on_task_status_change($1, $2, $3) AS res;";
    const result = await queryable.query(q, [userId, taskId, statusId]);
    return result.rows[0]?.res;
  }

  // notify to all task members of the change
  private static publishStatusChange(userId: string, taskId: string, change: any) {
    for (const member of change?.members || []) {
      if (member.user_id === userId) continue;
      NotificationsService.createNotification({
        userId: member.user_id,
        teamId: member.team_id,
        socketId: member.socket_id,
        message: change.message,
        taskId,
        projectId: change.project_id,
      });
    }
  }

  /** Runs `work` in one transaction, committing only when it returns a result. */
  private static async inTransaction<T>(work: (client: PoolClient) => Promise<T | null>): Promise<T | null> {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query(result ? "COMMIT" : "ROLLBACK");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  @HandleExceptions()
  public static async update(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const userId = req.user?.id as string;
    // Access was checked against the URL id, so nothing below may act on a different one.
    req.body.id = req.params.id;

    const q = `SELECT update_task($1) AS task;`;
    const { expected_updated_at: expectedUpdatedAt, expected_assignees: expectedAssignees, ...body } = req.body;
    let rows: any[];

    if (typeof expectedUpdatedAt === "string") {
      // The caller sends every field back, so refuse the write if the task changed since it was read.
      const guarded = await this.inTransaction(async (client) => {
        const unchanged = await client.query(
          "SELECT 1 FROM tasks WHERE id = $1 AND updated_at = $2::TIMESTAMPTZ FOR UPDATE;",
          [req.params.id, expectedUpdatedAt],
        );
        if (!unchanged.rows.length) return null;
        // Assigning someone leaves updated_at alone. New assignments wait on the row lock above,
        // so the list read here stays complete until commit.
        if (Array.isArray(expectedAssignees)) {
          const current = await client.query("SELECT team_member_id FROM tasks_assignees WHERE task_id = $1;", [req.params.id]);
          const ids = current.rows.map((row: { team_member_id: string }) => row.team_member_id);
          if (ids.sort().join() !== [...expectedAssignees].sort().join()) return null;
        }
        const change = await this.applyStatusChange(client, userId, req.params.id, body.status_id);
        const updated = await client.query(q, [JSON.stringify(body)]);
        return { change, rows: updated.rows };
      });
      if (!guarded) {
        return res.status(200).send(new ServerResponse(false, null, "The task changed while it was being updated. Fetch it again and retry."));
      }
      this.publishStatusChange(userId, req.params.id, guarded.change);
      rows = guarded.rows;
    } else {
      const updatedTask = await this.inTransaction(async (client) => {
        const change = await this.applyStatusChange(client, userId, req.params.id, body.status_id);
        const updated = await client.query(q, [JSON.stringify(body)]);
        return { change, rows: updated.rows };
      });
      this.publishStatusChange(userId, req.params.id, updatedTask?.change);
      rows = updatedTask?.rows || [];
    }

    const [data] = rows;
    const task = data.task || null;

    if (task) {
      this.sendAssignmentNotifications(task, userId);
    }

    if ("description" in req.body) {
      const teamId = req.user?.team_id as string;
      void syncTaskDescriptionLinks(req.body.project_id, req.body.id, teamId, req.body.description || "", userId);
    }

    return res.status(200).send(new ServerResponse(true, rows));
  }

  @HandleExceptions()
  public static async updateDuration(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { id } = req.params;
    const { start, end } = req.body;

    const q = `
      UPDATE tasks
      SET start_date = ($1)::TIMESTAMP,
          end_date   = ($2)::TIMESTAMP
      WHERE id = ($3)::UUID
      RETURNING id;
    `;
    const result = await db.query(q, [start, end, id]);
    const [data] = result.rows;
    if (data?.id) return res.status(200).send(new ServerResponse(true, {}));
    return res
      .status(200)
      .send(new ServerResponse(false, {}, "Task update failed!"));
  }

  @HandleExceptions()
  public static async updateStatus(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { status_id, task_id } = req.params;
    const { project_id, from_index, to_index } = req.body;
    const userId = req.user?.id as string;

    const canContinue = await TasksControllerV2.checkForCompletedDependencies(task_id, status_id);
    if (!canContinue) {
      return res.status(200).send(new ServerResponse(false, { completed_deps: false }, "Task has incomplete dependencies and cannot be marked as done."));
    }

    // The task and the status must both belong to this project.
    const pairResult = await db.query(
      `SELECT 1
         FROM tasks t
         INNER JOIN task_statuses ts ON ts.id = $2 AND ts.project_id = t.project_id
        WHERE t.id = $1 AND t.project_id = $3;`,
      [task_id, status_id, project_id]
    );
    if (!pairResult.rows.length) {
      return res.status(200).send(new ServerResponse(false, {}, "Task or status not found in this project."));
    }

    const q = `SELECT update_task_status($1, $2, $3, $4, $5) AS status;`;
    const persisted = await this.inTransaction(async (client) => {
      // Lock the row so the activity log records the status this write actually replaces.
      // The project is checked again in case the task was moved since the check above.
      const locked = await client.query("SELECT status_id FROM tasks WHERE id = $1 AND project_id = $2 FOR UPDATE;", [task_id, project_id]);
      if (!locked.rows.length) return null;
      const oldStatusId: string | null = locked.rows[0].status_id ?? null;
      const change = await this.applyStatusChange(client, userId, task_id, status_id);
      const result = await client.query(q, [
        task_id,
        project_id,
        status_id,
        from_index,
        to_index,
      ]);
      return result.rows[0]?.status ? { change, oldStatusId } : null;
    });
    if (persisted) {
      this.publishStatusChange(userId, task_id, persisted.change);
      void insertToActivityLogs({
        task_id,
        user_id: userId,
        attribute_type: IActivityLogAttributeTypes.STATUS,
        log_type: IActivityLogChangeType.UPDATE,
        old_value: persisted.oldStatusId,
        new_value: status_id,
      }).catch(log_error);

      return res.status(200).send(new ServerResponse(true, {}));
    }

    return res
      .status(200)
      .send(new ServerResponse(false, {}, "Task update failed!"));
  }

  @HandleExceptions()
  public static async updateTaskGroup(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const userId = req.user?.id as string;
    const { id: taskId } = req.params;
    const { group_type, group_value, project_id } = req.body;

    // Validate input
    if (!taskId || !group_type || !project_id) {
      return res.status(400).send(
        new ServerResponse(false, null, "Missing required fields: taskId, group_type, project_id")
      );
    }

    const validGroupTypes = ["status", "priority", "phase"];
    if (!validGroupTypes.includes(group_type)) {
      return res.status(400).send(
        new ServerResponse(false, null, `Invalid group_type: ${group_type}`)
      );
    }

    try {
      // For phase changes, use handle_on_task_phase_change to trigger cascade
      if (group_type === "phase") {
        // Convert group_value to UUID (or null if unmapping)
        const newPhaseId = group_value === "null" || !group_value ? null : group_value;

        // Call handle_on_task_phase_change to update task AND cascade to subtasks
        const phaseChangeQ = `SELECT handle_on_task_phase_change($1, $2) AS result;`;
        const phaseResult = await db.query(phaseChangeQ, [taskId, newPhaseId]);

        if (!phaseResult.rows[0]) {
          return res.status(500).send(
            new ServerResponse(false, null, "Failed to update phase")
          );
        }

        const phaseChangeResult = phaseResult.rows[0].result || {};
        const MAX_CASCADED_PHASE_SOCKET_EMITS = 100;
        const cascadedSubtasks = Array.isArray(phaseChangeResult.cascaded_subtasks)
          ? phaseChangeResult.cascaded_subtasks
          : [];

        // Emit socket event for phase change
        if (newPhaseId) {
          // Get phase info for socket event
          const phaseQ = `SELECT name, color_code FROM project_phases WHERE id = $1;`;
          const phaseInfoResult = await db.query(phaseQ, [newPhaseId]);
          const phaseInfo = phaseInfoResult.rows[0];

          IO.getInstance()?.to(project_id).emit(SocketEvents.TASK_PHASE_CHANGE.toString(), {
            id: newPhaseId,
            task_id: taskId,
            color_code: phaseInfo?.color_code || null,
            name: phaseInfo?.name || null,
          });

          for (const cascadedTask of cascadedSubtasks.slice(0, MAX_CASCADED_PHASE_SOCKET_EMITS)) {
            IO.getInstance()?.to(project_id).emit(SocketEvents.TASK_PHASE_CHANGE.toString(), {
              id: cascadedTask.phase_id,
              task_id: cascadedTask.task_id,
              color_code: cascadedTask.phase_color || null,
              name: cascadedTask.phase_name || null,
              is_cascaded: true,
            });
          }
        } else {
          // Phase cleared
          IO.getInstance()?.to(project_id).emit(SocketEvents.TASK_PHASE_CHANGE.toString(), {
            id: null,
            task_id: taskId,
            color_code: null,
          });

          for (const cascadedTask of cascadedSubtasks.slice(0, MAX_CASCADED_PHASE_SOCKET_EMITS)) {
            IO.getInstance()?.to(project_id).emit(SocketEvents.TASK_PHASE_CHANGE.toString(), {
              id: null,
              task_id: cascadedTask.task_id,
              color_code: null,
              is_cascaded: true,
            });
          }
        }

        if (cascadedSubtasks.length > MAX_CASCADED_PHASE_SOCKET_EMITS) {
          IO.getInstance()?.to(project_id).emit(SocketEvents.TASK_PHASE_CHANGE.toString(), {
            id: newPhaseId,
            task_id: taskId,
            is_cascaded: true,
            cascade_truncated: true,
            cascaded_count: cascadedSubtasks.length,
          });
        }

        return res.status(200).send(new ServerResponse(true, { done: true }));
      }

      // For status/priority changes, use standard update path
      const updateTaskQ = `SELECT update_task($1) AS task;`;
      const taskUpdateBody: any = {
        id: taskId,
        project_id,
      };

      // Set the appropriate field based on group_type
      if (group_type === "status") {
        taskUpdateBody.status_id = group_value;
      } else if (group_type === "priority") {
        taskUpdateBody.priority_id = group_value;
      }

      const updated = await this.inTransaction(async (client) => {
        let change: any;
        if (group_type === "status") {
          // handle_on_task_status_change must read the pre-update status; update_task
          // otherwise makes the transition look unchanged and suppresses recipients.
          change = await this.applyStatusChange(client, userId, taskId, group_value);
        }

        const result = await client.query(updateTaskQ, [JSON.stringify(taskUpdateBody)]);
        return { change, rows: result.rows };
      });
      const [data] = updated?.rows || [];

      if (group_type === "status") {
        this.publishStatusChange(userId, taskId, updated?.change);
        IO.getInstance()?.to(project_id).emit(SocketEvents.TASK_STATUS_CHANGE.toString(), data?.task);
      } else if (group_type === "priority") {
        IO.getInstance()?.to(project_id).emit(SocketEvents.TASK_PRIORITY_CHANGE.toString(), data?.task);
      }

      return res.status(200).send(new ServerResponse(true, { done: true }));
    } catch (error) {
      log_error("Update Task Group Error:", error);
      return res.status(500).send(
        new ServerResponse(false, null, "Failed to update task group")
      );
    }
  }

  @HandleExceptions()
  public static async getTasksByProject(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { id } = req.params;
    const q = `SELECT get_project_gantt_tasks($1) AS gantt_tasks;`;
    const result = await db.query(q, [id]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data?.gantt_tasks));
  }

  @HandleExceptions()
  public static async getTasksBetweenRange(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { project_id, start_date, end_date } = req.query;
    const q = `
      SELECT pm.id,
             (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(rec))), '[]' ::JSON)
              FROM (SELECT t.id,
                           t.name,
                           t.start_date,
                           t.project_id,
                           t.priority_id,
                           t.done,
                           t.end_date,
                           (SELECT color_code
                            FROM projects
                            WHERE projects.id = t.project_id) AS color_code,
                           (SELECT name FROM task_statuses WHERE id = t.status_id) AS status
                    FROM tasks_assignees ta,
                         tasks t
                    WHERE t.archived IS FALSE
                      AND ta.project_member_id = pm.id
                      AND t.id = ta.task_id
                      AND start_date IS NOT NULL
                      AND end_date IS NOT NULL
                    ORDER BY start_date) rec) AS tasks
      FROM project_members pm
      WHERE project_id = $1;
    `;
    const result = await db.query(q, [project_id]);
    const obj: any = {};

    const minMaxDates: { min_date: string; max_date: string } =
      await getMinMaxOfTaskDates(project_id as string);

    const dates = await getDates(
      minMaxDates.min_date || (start_date as string),
      minMaxDates.max_date || (end_date as string),
    );
    const months = await getWeekRange(dates);

    for (const element of result.rows) {
      obj[element.id] = element.tasks;
      for (const task of element.tasks) {
        const min: number = dates.findIndex((date) =>
          moment(task.start_date).isSame(date.date, "days"),
        );
        const max: number = dates.findIndex((date) =>
          moment(task.end_date).isSame(date.date, "days"),
        );
        task.min = min + 1;
        task.max = max > 0 ? max + 2 : max;
      }
    }

    return res
      .status(200)
      .send(new ServerResponse(true, { tasks: [obj], dates, months }));
  }

  @HandleExceptions()
  public static async getGanttTasksByProject(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `
      SELECT id,
             name,
             start_date,
             project_id,
             priority_id,
             done,
             end_date,
             (SELECT color_code
              FROM projects
              WHERE projects.id = project_id) AS color_code,
             (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status,
             parent_task_id,
             parent_task_id IS NOT NULL AS is_sub_task,
             (SELECT name FROM tasks WHERE id = tasks.parent_task_id) AS parent_task_name,
             (SELECT COUNT('*')::INT FROM tasks WHERE parent_task_id = tasks.id) AS sub_tasks_count
      FROM tasks
      WHERE archived IS FALSE
        AND project_id = $1
        AND parent_task_id IS NULL
      ORDER BY start_date;
    `;
    const result = await db.query(q, [req.query.project_id]);

    const minMaxDates: {
      min_date: string;
      max_date: string;
    } = await getMinMaxOfTaskDates(req.query.project_id as string);

    if (!minMaxDates.max_date && !minMaxDates.min_date) {
      minMaxDates.min_date = moment().format();
      minMaxDates.max_date = moment().add(45, "days").format();
    }

    const dates = await getDates(minMaxDates.min_date, minMaxDates.max_date);
    const weeks = await getWeekRange(dates);
    const months = await getMonthRange(dates);

    for (const task of result.rows) {
      const min: number = dates.findIndex((date) =>
        moment(task.start_date).isSame(date.date, "days"),
      );
      const max: number = dates.findIndex((date) =>
        moment(task.end_date).isSame(date.date, "days"),
      );
      task.show_sub_tasks = false;
      task.sub_tasks = [];
      task.min = min + 1;
      task.max = max > 0 ? max + 2 : max;
    }

    return res
      .status(200)
      .send(
        new ServerResponse(true, { tasks: result.rows, dates, weeks, months }),
      );
  }

  @HandleExceptions()
  public static async getProjectTasksByTeam(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT get_resource_gantt_tasks($1) AS gantt_tasks;`;
    const result = await db.query(q, [req.user?.id ?? null]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data?.gantt_tasks));
  }

  @HandleExceptions()
  public static async quickSearch(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const queryParams: any[] = [req.user?.team_id || null, req.user?.id || null];
    let paramOffset = 3;

    let filterByMember = "";
    if (!req.user?.owner && !req.user?.is_admin) {
      queryParams.push(req.user?.id || null);
      filterByMember = ` AND is_member_of_project(p.id, $${paramOffset}, $1) `;
      paramOffset++;
    }

    const { searchQuery, searchParams, size, offset } = this.toPaginationOptions(
      req.query,
      ["t.name", "(p.key || '-' || t.task_no::text)"],
      false,
      paramOffset,
    );
    queryParams.push(...searchParams);
    paramOffset += searchParams.length;

    const assigneeScopeClause = buildMultiProjectAssigneeScopeClause(
      "t.id",
      2,
      isAssigneeScopeSessionExempt(req.user)
    );

    const q = `
      SELECT t.id, t.name, t.task_no,
             p.id AS project_id, p.name AS project_name, p.key AS project_key
      FROM tasks t
             INNER JOIN projects p ON p.id = t.project_id
      WHERE p.team_id = $1
        AND t.archived IS FALSE
        AND NOT EXISTS (SELECT 1 FROM archived_projects ap WHERE ap.project_id = p.id AND ap.user_id = $2)
        ${filterByMember} ${assigneeScopeClause} ${searchQuery}
      ORDER BY t.updated_at DESC
      LIMIT $${paramOffset} OFFSET $${paramOffset + 1};
    `;
    queryParams.push(size, offset);

    const result = await db.query(q, queryParams);

    return res.status(200).send(new ServerResponse(true, { total: result.rowCount, data: result.rows }));
  }

  @HandleExceptions()
  public static async getSelectedTasksByProject(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT get_selected_tasks($1) AS tasks`;
    const result = await db.query(q, [req.params.id]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data?.tasks));
  }

  @HandleExceptions()
  public static async getUnselectedTasksByProject(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT get_unselected_tasks($1) AS tasks`;
    const result = await db.query(q, [req.params.id]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data?.tasks));
  }

  /** Should migrate getProjectTasksByStatus to this */
  @HandleExceptions()
  public static async getProjectTasksByStatusV2(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    // Get all statuses
    const q1 = `
      SELECT task_statuses.id, task_statuses.name, stsc.color_code
      FROM task_statuses
             INNER JOIN sys_task_status_categories stsc ON task_statuses.category_id = stsc.id
      WHERE project_id = $1
        AND team_id = $2
      ORDER BY task_statuses.sort_order;
    `;
    const result1 = await db.query(q1, [req.query.project, req.user?.team_id]);
    const statuses = result1.rows;

    const dataset = [];

    // Query tasks of statuses
    for (const status of statuses) {
      const q2 = `SELECT get_tasks_by_status($1, $2) AS tasks`;
      const result2 = await db.query(q2, [req.params.id, status]);
      const [data] = result2.rows;

      for (const task of data.tasks) {
        task.name_color = getColor(task.name);
        task.names = this.createTagList(task.assignees);
        task.names.map((a: any) => (a.color_code = getColor(a.name)));
      }
      dataset.push(data);
    }

    return res.status(200).send(new ServerResponse(true, dataset));
  }

  @HandleExceptions()
  public static async getProjectTasksByStatus(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT get_tasks_by_status($1,$2) AS tasks`;
    const result = await db.query(q, [req.params.id, req.query.status]);
    const [data] = result.rows;

    for (const task of data.tasks) {
      task.name_color = getColor(task.name);
      task.names = this.createTagList(task.assignees);
      task.all_labels = task.labels;
      task.labels = this.createTagList(task.labels, 3);
      task.names.map((a: any) => (a.color_code = getColor(a.name)));
    }

    return res.status(200).send(new ServerResponse(true, data?.tasks));
  }

  @HandleExceptions()
  public static async deleteById(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const taskId = req.params.id;
    const userId = req.user?.id as string;

    // First, get task details before deletion to log the activity
    const taskDetailsQuery = `
      SELECT t.id, t.project_id, p.team_id, o.id AS organization_id, t.name
      FROM tasks t
      INNER JOIN projects p ON t.project_id = p.id
      INNER JOIN teams team ON team.id = p.team_id
      LEFT JOIN organizations o ON o.user_id = team.user_id
      WHERE t.id = $1;
    `;
    const taskDetailsResult = await db.query(taskDetailsQuery, [taskId]);

    if (taskDetailsResult.rows.length === 0) {
      return res
        .status(404)
        .send(new ServerResponse(false, null, "Task not found"));
    }

    const taskDetails = taskDetailsResult.rows[0];

    // Log the task deletion activity
    const activityLog: IActivityLog = {
      task_id: undefined,
      team_id: taskDetails.team_id,
      project_id: taskDetails.project_id,
      attribute_type: IActivityLogAttributeTypes.NAME,
      user_id: userId,
      log_type: IActivityLogChangeType.DELETE,
      old_value: taskDetails.name,
      new_value: null,
    };

    // Now delete the task
    const q = `DELETE
               FROM tasks
               WHERE id = $1
               RETURNING id;`;
    const result = await db.query(q, [taskId]);

    // A concurrent request may have deleted the task since the SELECT above; only the request
    // that removed the row records the deletion.
    if (!result.rowCount) {
      return res.status(200).send(new ServerResponse(true, []));
    }

    await insertToActivityLogs(activityLog);

    if (taskDetails.organization_id && req.user) {
      logAuditEvent({
        organizationId: taskDetails.organization_id,
        teamId: taskDetails.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: AUDIT_EVENT_TYPE.TASK_DELETED.id,
        description: `Deleted task "${taskDetails.name}"`,
      });
    }

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      taskDetails.project_id,
      false,
    );

    return res.status(200).send(new ServerResponse(true, []));
  }

  @HandleExceptions()
  public static async getById(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT get_task_form_view_model($1, $2, $3, $4) AS view_model;`;
    const result = await db.query(q, [
      req.user?.id ?? null,
      req.user?.team_id ?? null,
      req.query.task_id ?? null,
      (req.query.project_id as string) || null,
    ]);
    const [data] = result.rows;

    const default_model = {
      task: {},
      priorities: [],
      projects: [],
      statuses: [],
      team_members: [],
      custom_columns: [],
    };

    const task = data.view_model.task || null;

    if (!task)
      return res.status(200).send(new ServerResponse(true, default_model));

    if (data.view_model && task) {
      task.assignees.map((a: any) => {
        a.color_code = getColor(a.name);
        return a;
      });

      task.names = WorklenzControllerBase.createTagList(task.assignees);
      task.assignee_names = task.names;

      const planningResult = await db.query(
        "SELECT story_points, epic_id, release_id, is_blocked, issue_type FROM tasks WHERE id = $1;",
        [task.id]
      );
      task.story_points = planningResult.rows[0]?.story_points ?? null;
      task.epic_id = planningResult.rows[0]?.epic_id ?? null;
      task.release_id = planningResult.rows[0]?.release_id ?? null;
      task.is_blocked = planningResult.rows[0]?.is_blocked === true;
      task.issue_type = planningResult.rows[0]?.issue_type || "task";

      const totalMinutes = task.total_minutes;
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;

      task.total_hours = hours;
      task.total_minutes = minutes;
      task.assignees = (task.assignees || []).map((i: any) => i.team_member_id);

      task.timer_start_time = moment(task.timer_start_time).valueOf();

      task.status_color = task.status_color + TASK_STATUS_COLOR_ALPHA;
    }

    const projectId =
      ((req.query.project_id as string) || task?.project_id || null);
    const [customColumns, customColumnValues] = await Promise.all([
      TasksController.getTaskDrawerCustomColumns(projectId),
      TasksController.getTaskDrawerCustomColumnValues(task?.id || null, projectId),
    ]);

    data.view_model.custom_columns = customColumns;

    if (task) {
      task.custom_column_values = customColumnValues;
      if (projectId) {
        const projDates = await db.query(
          "SELECT start_date, end_date FROM projects WHERE id = $1 LIMIT 1;",
          [projectId]
        );
        task.project_start_date = projDates.rows[0]?.start_date ?? null;
        task.project_end_date = projDates.rows[0]?.end_date ?? null;
      }
    }

    for (const member of data.view_model?.team_members || []) {
      member.color_code = getColor(member.name);
    }

    const t = await getTaskCompleteInfo(task);
    const info = await TasksControllerV2.getTaskCompleteRatio(
      t.parent_task_id || t.id,
    );

    if (info) {
      t.complete_ratio = info.ratio;
      t.completed_count = info.total_completed;
      t.total_tasks_count = info.total_tasks;
    }

    // Ensure task drawer always receives the latest custom column values
    // even if helper transformations overwrite task properties.
    t.custom_column_values = customColumnValues;

    // TVR-13: parent of assigned-only subtask is viewable but not editable
    t.assignee_scope_readonly = await isAssigneeScopeReadonlyForTask(
      req.user?.id,
      t.id,
      req.user
    );

    data.view_model.task = t;

    return res
      .status(200)
      .send(new ServerResponse(true, data.view_model || default_model));
  }

  @HandleExceptions()
  public static async createQuickTask(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT create_quick_task($1) AS task_id;`;
    req.body.reporter_id = req.user?.id ?? null;
    req.body.team_id = req.user?.team_id ?? null;
    req.body.total_minutes = toMinutes(
      req.body.total_hours,
      req.body.total_minutes,
    );
    const result = await db.query(q, [JSON.stringify(req.body)]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async createHomeTask(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT create_home_task($1);`;
    let endDate = req.body.end_date;
    switch (endDate) {
      case "Today":
        endDate = moment().format();
        break;
      case "Tomorrow":
        endDate = moment().add(1, "days").format();
        break;
      case "Next Week":
        endDate = moment().add(1, "weeks").endOf("isoWeek").format();
        break;
      case "Next Month":
        endDate = moment().add(1, "months").endOf("month").format();
        break;
      case "No Due Date":
        endDate = null;
        break;
      default:
        endDate = null;
    }
    req.body.end_date = endDate;
    req.body.reporter_id = req.user?.id ?? null;
    req.body.team_id = req.user?.team_id ?? null;
    const result = await db.query(q, [JSON.stringify(req.body)]);
    const [data] = result.rows;
    return res
      .status(200)
      .send(new ServerResponse(true, data.create_home_task.task));
  }

  @HandleExceptions()
  public static async bulkChangeStatus(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT bulk_change_tasks_status($1, $2) AS task;`;
    const result = await db.query(q, [JSON.stringify(req.body), req.user?.id]);
    const [data] = result.rows;

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
      false,
    );

    return res
      .status(200)
      .send(new ServerResponse(true, { failed_tasks: data.task }));
  }

  @HandleExceptions()
  public static async bulkChangePriority(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT bulk_change_tasks_priority($1, $2) AS task;`;
    const result = await db.query(q, [JSON.stringify(req.body), req.user?.id]);
    const [data] = result.rows;

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
    );

    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async bulkChangePhase(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT bulk_change_tasks_phase($1, $2) AS task;`;
    const result = await db.query(q, [JSON.stringify(req.body), req.user?.id]);
    const [data] = result.rows;

    if (req.body.phase_id && req.body.phase_id !== UNMAPPED) {
      const taskIds = (req.body.tasks as Array<{ id: string }>).map(task => task.id);
      await advanceBacklogIssuesToTodo(taskIds);
    }

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
    );

    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async bulkChangeStartDate(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT bulk_change_tasks_start_date($1, $2) AS result;`;
    const result = await db.query(q, [JSON.stringify(req.body), req.user?.id]);
    const [data] = result.rows;

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
    );

    return res
      .status(200)
      .send(new ServerResponse(true, data?.result || { updated_count: 0 }));
  }

  @HandleExceptions()
  public static async bulkDelete(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const userId = req.user?.id as string;
    const taskIds = req.body.tasks.map((t: any) => t.id);

    // Step 1: fetch task details BEFORE deleting (task row won't exist after delete)
    const detailsQ = `
      SELECT t.id, t.name, t.project_id, p.team_id, o.id AS organization_id
      FROM tasks t
      INNER JOIN projects p ON t.project_id = p.id
      INNER JOIN teams team ON team.id = p.team_id
      LEFT JOIN organizations o ON o.user_id = team.user_id
      WHERE t.id = ANY($1::uuid[])
      ORDER BY t.id
      FOR UPDATE OF t;
    `;
    // Step 2: delete the tasks via Postgres function
    const bodyWithUser = {
      ...req.body,
      user_id: userId,
    };
    const q = `SELECT bulk_delete_tasks($1) AS task;`;

    // The row locks make the fetched list exactly the tasks this request deletes: a concurrent
    // delete of the same task waits here and then finds nothing left to record.
    let taskDetailsList: any[] = [];
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const detailsResult = await client.query(detailsQ, [taskIds]);
      taskDetailsList = detailsResult.rows;
      await client.query(q, [JSON.stringify(bodyWithUser)]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    // Step 3: write one activity log per task AFTER delete
    // task_id: undefined (NULL) so FK cascade cannot wipe these rows
    for (const task of taskDetailsList) {
      await insertToActivityLogs({
        task_id: undefined,
        team_id: task.team_id,
        project_id: task.project_id,
        attribute_type: IActivityLogAttributeTypes.NAME,
        user_id: userId,
        log_type: IActivityLogChangeType.DELETE,
        old_value: task.name,
        new_value: null,
      });

      if (task.organization_id && req.user) {
        logAuditEvent({
          organizationId: task.organization_id,
          teamId: task.team_id || null,
          actor: actorFromSessionUser(req.user),
          eventType: AUDIT_EVENT_TYPE.TASK_DELETED.id,
          description: `Deleted task "${task.name}"`,
        });
      }
    }

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
      false,
    );
    return res.status(200).send(new ServerResponse(true, { deleted_tasks: taskIds }));
  }

  @HandleExceptions()
  public static async bulkArchive(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT bulk_archive_tasks($1) AS task;`;
    req.body.type = req.query.type;
    await db.query(q, [JSON.stringify(req.body)]);
    const tasks = req.body.tasks.map((t: any) => t.id);
    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
    );
    return res.status(200).send(new ServerResponse(true, tasks));
  }

  @HandleExceptions()
  public static async bulkAssignMe(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    req.body.team_id = req.user?.team_id;
    req.body.user_id = req.user?.id;

    const [task] = req.body.tasks || [];

    const q = `SELECT bulk_assign_to_me($1) AS task;`;
    await db.query(q, [JSON.stringify(req.body)]);

    const assignees = await getAssignees(task.id);
    const members = await getTeamMembers(req.body.team_id);
    // for inline display
    const names = WorklenzControllerBase.createTagList(assignees);

    const data = { id: task.id, members, assignees, names };

    const activityLog: IActivityLog = {
      task_id: task.id,
      attribute_type: "assignee",
      user_id: req.user?.id,
      log_type: "assign",
      old_value: null,
      new_value: req.user?.id,
      next_string: req.user?.name,
    };

    insertToActivityLogs(activityLog);

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
    );
    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async bulkAssignLabel(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    if (req.body.text) {
      const q0 = `SELECT bulk_assign_or_create_label($1) AS label;`;

      req.body.team_id = req.user?.team_id;
      req.body.color = getRandomColorCode();

      await db.query(q0, [JSON.stringify(req.body)]);
    } else {
      const q = `SELECT bulk_assign_label($1, $2) AS task;`;
      await db.query(q, [JSON.stringify(req.body), req.user?.id as string]);
    }

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
    );
    return res.status(200).send(new ServerResponse(true, null));
  }

  @HandleExceptions()
  public static async bulkAssignMembers(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { tasks, members, project_id } = req.body;
    try {
      for (const task of tasks) {
        for (const member of members) {
          await TasksController.createTaskBulkAssignees(
            member.id,
            project_id,
            task.id,
            req.user?.id as string,
          );
        }
      }
      TasksController.notifyProjectUpdates(
        req.user?.socket_id as string,
        project_id as string,
      );
      return res.status(200).send(new ServerResponse(true, null));
    } catch (error) {
      return res
        .status(500)
        .send(new ServerResponse(false, "An error occurred"));
    }
  }

  public static async createTaskAssignee(
    memberId: string,
    projectId: string,
    taskId: string,
    userId: string,
  ) {
    const q = `SELECT create_task_assignee($1,$2,$3,$4)`;
    const result = await db.query(q, [memberId, projectId, taskId, userId]);
    return result.rows;
  }

  public static async createTaskBulkAssignees(
    memberId: string,
    projectId: string,
    taskId: string,
    userId: string,
  ) {
    const q = `SELECT create_bulk_task_assignees($1,$2,$3,$4)`;
    const result = await db.query(q, [memberId, projectId, taskId, userId]);
    return result.rows;
  }

  @HandleExceptions()
  public static async getProjectTaskAssignees(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `
      SELECT DISTINCT project_members.team_member_id AS id,
             tmiv.name,
             tmiv.email,
             tmiv.avatar_url
      FROM project_members
             LEFT JOIN team_member_info_view tmiv ON project_members.team_member_id = tmiv.team_member_id
      WHERE project_id = $1
        AND EXISTS(SELECT 1 FROM tasks_assignees WHERE project_member_id = project_members.id)
        AND NOT EXISTS(
          -- Exclude members who are ONLY guests (only have GUEST access, no other access)
          SELECT 1
          FROM project_members pm_guest
          WHERE pm_guest.team_member_id = project_members.team_member_id
            AND pm_guest.project_access_level_id = (
                SELECT id FROM project_access_levels WHERE key = 'GUEST'
            )
            AND NOT EXISTS(
                SELECT 1
                FROM project_members pm_non_guest
                WHERE pm_non_guest.team_member_id = project_members.team_member_id
                  AND pm_non_guest.project_access_level_id != (
                      SELECT id FROM project_access_levels WHERE key = 'GUEST'
                  )
            )
        );
    `;
    const result = await db.query(q, [req.params.id]);

    for (const member of result.rows) {
      member.color_code = getColor(member.name);
    }

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async bulkChangeDueDate(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT bulk_change_tasks_due_date($1, $2) AS result;`;
    const result = await db.query(q, [JSON.stringify(req.body), req.user?.id]);
    const [data] = result.rows;

    TasksController.notifyProjectUpdates(
      req.user?.socket_id as string,
      req.query.project as string,
    );

    return res
      .status(200)
      .send(new ServerResponse(true, data?.result || { updated_count: 0 }));
  }
}
