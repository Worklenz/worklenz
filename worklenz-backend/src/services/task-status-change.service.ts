import db from "../config/db";
import { log_error } from "../shared/utils";
import { insertToActivityLogs } from "./activity-logs/activity-logs.service";
import { IActivityLogAttributeTypes, IActivityLogChangeType } from "./activity-logs/interfaces";
import { ExternalNotificationsService } from "./external-notifications.service";
import { NotificationsService } from "./notifications/notifications.service";
import { recordTaskStatusHistory } from "./reporting-analytics/task-status-history.service";

export interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
}

export interface StatusChangeResponsePayload {
  message?: string;
  project_id?: string;
  color_code?: string;
  color_code_dark?: string;
  completed_at?: string | null;
  status_category?: {
    is_done?: boolean;
    is_doing?: boolean;
    is_todo?: boolean;
  };
  members?: Array<{
    user_id?: string;
    team_id?: string;
    socket_id?: string;
  }>;
  [key: string]: unknown;
}

export interface ApplyTaskStatusChangeResult {
  changeResponse: StatusChangeResponsePayload;
  previousProgress: number | null;
  progressUpdatedTo100: boolean;
}

/**
 * Applies `handle_on_task_status_change` and its accompanying progress update on
 * the caller's queryable (pool or open transaction client).
 */
export async function applyTaskStatusChange(
  queryable: Queryable,
  params: {
    userId: string;
    taskId: string;
    newStatusId: string;
  }
): Promise<ApplyTaskStatusChangeResult> {
  const results = await queryable.query("SELECT handle_on_task_status_change($1, $2, $3) AS res;", [
    params.userId,
    params.taskId,
    params.newStatusId,
  ]);
  const changeResponse: StatusChangeResponsePayload = results.rows[0]?.res || {};

  // The function above compares status names, so it skips a move between two statuses with the same
  // name. It only returns a message when it did change the status; writing again after that could undo
  // a change someone else made in between. The tasks trigger sets completed_at.
  if (!changeResponse.message) {
    const moved = await queryable.query(
      `UPDATE tasks SET status_id = $2 WHERE id = $1 AND status_id IS DISTINCT FROM $2 RETURNING completed_at`,
      [params.taskId, params.newStatusId]
    );
    if (moved?.rows?.[0]) changeResponse.completed_at = moved.rows[0].completed_at;
  }

  let previousProgress: number | null = null;
  let progressUpdatedTo100 = false;

  if (changeResponse.status_category?.is_done) {
    const progressResult = await queryable.query(
      `SELECT progress_value, manual_progress
         FROM tasks
        WHERE id = $1`,
      [params.taskId]
    );
    const currentProgress = progressResult.rows[0]?.progress_value ?? null;
    previousProgress = currentProgress;

    if (currentProgress !== 100) {
      await queryable.query(
        `UPDATE tasks
            SET progress_value = 100, manual_progress = TRUE
          WHERE id = $1`,
        [params.taskId]
      );
      progressUpdatedTo100 = true;
    }
  } else {
    await queryable.query(
      `UPDATE tasks
          SET manual_progress = FALSE, progress_value = NULL
        WHERE id = $1`,
      [params.taskId]
    );
  }

  return {
    changeResponse,
    previousProgress,
    progressUpdatedTo100,
  };
}

/**
 * Best-effort post-commit side effects for a task status change:
 * - in-app notifications to task members (excluding actor)
 * - optional task_activity_logs entries when not already written inside the transaction
 * - task status history row
 * - external notifications (Slack/Teams)
 *
 * Errors are logged and never rethrown so a committed write never turns into a 5xx.
 */
export async function publishTaskStatusChangeEffects(params: {
  userId: string;
  actorName?: string | null;
  taskId: string;
  projectId: string | null | undefined;
  teamId?: string | null;
  oldStatusId: string | null;
  newStatusId: string;
  changeResponse: StatusChangeResponsePayload;
  previousProgress?: number | null;
  progressUpdatedTo100?: boolean;
  skipActivityLogs?: boolean;
}): Promise<void> {
  const { changeResponse, userId, taskId, oldStatusId, newStatusId } = params;
  const projectId = params.projectId || changeResponse.project_id;

  try {
    for (const member of changeResponse.members || []) {
      if (!member.user_id || member.user_id === userId) continue;
      NotificationsService.createNotification({
        userId: member.user_id,
        teamId: member.team_id as string,
        socketId: member.socket_id as string,
        message: changeResponse.message || "",
        taskId,
        projectId: changeResponse.project_id || (projectId as string),
      });
    }
  } catch (error) {
    log_error(error);
  }

  if (!params.skipActivityLogs) {
    try {
      if (oldStatusId !== newStatusId) {
        await insertToActivityLogs({
          task_id: taskId,
          team_id: params.teamId || undefined,
          project_id: projectId || undefined,
          user_id: userId,
          attribute_type: IActivityLogAttributeTypes.STATUS,
          log_type: IActivityLogChangeType.UPDATE,
          old_value: oldStatusId,
          new_value: newStatusId,
        });
      }
      if (params.progressUpdatedTo100) {
        await insertToActivityLogs({
          task_id: taskId,
          team_id: params.teamId || undefined,
          project_id: projectId || undefined,
          user_id: userId,
          attribute_type: IActivityLogAttributeTypes.PROGRESS,
          log_type: IActivityLogChangeType.UPDATE,
          old_value:
            params.previousProgress !== null && params.previousProgress !== undefined
              ? String(params.previousProgress)
              : "0",
          new_value: "100",
        });
      }
    } catch (error) {
      log_error(error);
    }
  }

  try {
    await recordTaskStatusHistory({
      taskId,
      newStatusId,
      previousStatusId: oldStatusId,
      changedBy: userId,
    });
  } catch (historyError) {
    log_error(historyError as Error);
  }

  if (projectId) {
    try {
      let actorName = params.actorName;
      if (!actorName) {
        const userResult = await db.query(`SELECT name FROM users WHERE id = $1`, [userId]);
        actorName = userResult.rows[0]?.name || "Unknown User";
      }

      const notificationType = changeResponse.status_category?.is_done
        ? "task_completed"
        : "status_changed";

      await ExternalNotificationsService.sendExternalNotifications(
        projectId,
        taskId,
        notificationType,
        actorName || "Unknown User",
        {
          oldStatusId: oldStatusId ?? undefined,
          newStatusId,
        },
        userId
      );
    } catch (notifError) {
      log_error("Error sending external notifications:", notifError);
    }
  }
}
