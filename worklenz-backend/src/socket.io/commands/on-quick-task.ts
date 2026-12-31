import {Server, Socket} from "socket.io";
import db from "../../config/db";
import {toMinutes} from "../../shared/utils";
import {SocketEvents} from "../events";

import {getLoggedInUserIdFromSocket, notifyProjectUpdates} from "../util";
import TasksControllerV2 from "../../controllers/tasks-controller-v2";
import {UNMAPPED} from "../../shared/constants";
import moment from "moment";
import momentTime from "moment-timezone";
import { logEndDateChange, logStartDateChange, logStatusChange } from "../../services/activity-logs/activity-logs.service";
import { ExternalNotificationsService } from "../../services/external-notifications.service";
import { log_error } from "../../shared/utils";
import { isTaskCreationRestricted } from "../../shared/task-creation-restriction";
import { logAuditEvent } from "../../services/audit-log.service";
import { AUDIT_EVENT_TYPE } from "../../shared/audit-log-constants";

import { createQuickTaskRecord } from "../../shared/create-quick-task-record";
import { verifyNonGuestProjectAccessSocket } from "../authorization";
import { PROJECT_ROLE_PERMISSIONS } from "../../shared/organization-permissions";

export async function getTaskCompleteInfo(task: any) {
  if (!task) return null;

  const q2 = "SELECT get_task_complete_info($1, $2) AS res;";
  const result2 = await db.query(q2, [task.id, null]);
  const [d2] = result2.rows;

  task.completed_count = d2.res.total_completed || 0;
  if (task.sub_tasks_count > 0)
    task.sub_tasks_count = d2.res.total_tasks;
  return task;
}

async function updateCompleteInfo(data: any, model: any) {
  const info = await TasksControllerV2.getTaskCompleteRatio(data.task.parent_task_id || data.task.id);
  if (info) {
    model.complete_ratio = info.ratio;
    model.completed_count = info.total_completed;
    model.total_tasks_count = info.total_tasks;
  }
}

function updatePhaseInfo(model: any, body: any) {
  model.phase_id = body.phase_id;

  // if (model.phase_name) {
  //   model.phase_color = model.phase_color;
  // }
}

function createGaantTask(body: any) {
  const fromStart = Math.floor(body.offset) / 35;
  const duration = Math.floor(body.width) / 35;
  const chartStartDate = moment(body.chart_start);

  body.start_date = chartStartDate.add(fromStart, "days").format("YYYY-MM-DD").trim();
  body.end_date = moment(body.start_date).add(duration - 1, "days").format("YYYY-MM-DD").trim();

  return body;
}

function isSuccessfulQuickTask(response: unknown): response is { id: string } {
  return (
    !!response &&
    typeof response === "object" &&
    !!(response as { id?: string }).id &&
    !(response as { error?: boolean }).error
  );
}

export async function on_quick_task(_io: Server, socket: Socket, data?: string, acknowledge?: (response: unknown) => void) {
  let hasResponded = false;
  const respond = (response: unknown) => {
    if (hasResponded) return;
    hasResponded = true;
    // Ack-based callers (e.g. example task rows) get a correlated response for timeouts/retries.
    // Successful creates must also emit QUICK_TASK so shared socket handlers can update the UI
    // immediately. Failures/null stay ack-only when an ack is present.
    if (typeof acknowledge === "function") {
      acknowledge(response);
      if (isSuccessfulQuickTask(response)) {
        socket.emit(SocketEvents.QUICK_TASK.toString(), response);
      }
      return;
    }
    socket.emit(SocketEvents.QUICK_TASK.toString(), response);
  };
  try {
    const body = JSON.parse(data as string);

    body.name = (body.name || "").trim();
    body.priority_id = body.priority_id?.trim() || null;
    body.status_id = body.status_id?.trim() || null;
    body.phase_id = body.phase_id?.trim() || null;
    body.end_date = body.end_date?.trim() || null;

    if (body.priority_id === UNMAPPED) body.priority_id = null;
    if (body.phase_id === UNMAPPED) body.phase_id = null;
    if (body.status_id === UNMAPPED) body.status_id = null;

    if (body.is_dragged) createGaantTask(body);

    if (body.name.length > 0) {
      if (!(await verifyNonGuestProjectAccessSocket(socket, body.project_id, PROJECT_ROLE_PERMISSIONS.CREATE_TASKS))) {
        respond({ error: true, message: "You do not have permission to create tasks." });
        return;
      }
      // Check restrict_task_creation before proceeding
      const userId = getLoggedInUserIdFromSocket(socket);
      if (userId && body.project_id) {
        const restricted = await isTaskCreationRestricted(userId, body.project_id);
        if (restricted) {
          respond({
            error: true,
            message: "Task creation is restricted. Please contact admin for access."
          });
          return;
        }
      }

      body.total_minutes = toMinutes(body.total_hours, body.total_minutes);
      const result = await createQuickTaskRecord(JSON.stringify(body), body.project_id, body.issue_type);
      const [d] = result.rows;
      if (d.task) {
        const userId = getLoggedInUserIdFromSocket(socket);
        try {
          const auditScopeResult = await db.query(
            `SELECT p.team_id, o.id AS organization_id,
                    COALESCE(NULLIF(BTRIM(u.name), ''), u.email, 'Unknown user') AS actor_name
             FROM projects p
             INNER JOIN teams team ON team.id = p.team_id
             LEFT JOIN organizations o ON o.user_id = team.user_id
             LEFT JOIN users u ON u.id = $2
             WHERE p.id = $1;`,
            [d.task.project_id, userId],
          );
          const auditScope = auditScopeResult.rows[0];

          if (auditScope?.organization_id) {
            logAuditEvent({
              organizationId: auditScope.organization_id,
              teamId: auditScope.team_id || null,
              actor: { userId, name: auditScope.actor_name },
              eventType: AUDIT_EVENT_TYPE.TASK_CREATED.id,
              description: `Created task "${d.task.name || body.name}"`,
            });
          }
        } catch (auditError) {
          log_error("Failed to determine quick-task audit scope:", auditError);
        }

        if (body.chart_start) {
          d.task.chart_start = moment(body.chart_start).format("YYYY-MM-DD");
        }

        const model = TasksControllerV2.updateTaskViewModel(d.task);

        await updateCompleteInfo(d, model);

        updatePhaseInfo(model, body);

        respond(model);

        if (body.is_dragged) {
          logStartDateChange({
            task_id: d.task.id,
            socket,
            new_value: d.task.start_date ? momentTime.utc(d.task.start_date).format('YYYY-MM-DD') : null,
            old_value: null
          });

          logEndDateChange({
            task_id: d.task.id,
            socket,
            new_value: d.task.end_date ? momentTime.utc(d.task.end_date).format('YYYY-MM-DD') : null,
            old_value: null
          });
        }

        logStatusChange({
          task_id: d.task.id,
          socket,
          new_value: d.task.status,
          old_value: null
        });

        notifyProjectUpdates(socket, d.task.id);

        // Send external notifications (Slack, Teams)
        try {
          const userQuery = `SELECT name FROM users WHERE id = $1`;
          const userResult = await db.query(userQuery, [userId]);
          const userName = userResult.rows[0]?.name || "Unknown User";
          
          await ExternalNotificationsService.sendExternalNotifications(
            d.task.project_id,
            d.task.id,
            "task_created",
            userName,
            undefined,
            userId
          );
        } catch (notifError) {
          log_error("Error sending external notifications:", notifError);
          // Don't throw - continue even if notifications fail
        }
      } else {
        respond(null);
      }
    } else {
      // Empty task name, emit null to indicate no task was created
      respond(null);
    }
  } catch (error) {
    log_error(error);
    respond(null);
  }
}
