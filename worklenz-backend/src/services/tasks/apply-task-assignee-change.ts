import type { PoolClient } from "pg";
import db from "../../config/db";
import { runAssignOrRemove } from "../../socket.io/commands/on-quick-assign-or-remove";
import { SocketEvents } from "../../socket.io/events";
import { insertToActivityLogs } from "../activity-logs/activity-logs.service";
import { IActivityLogAttributeTypes, IActivityLogChangeType } from "../activity-logs/interfaces";
import { NotificationsService } from "../notifications/notifications.service";
import { ExternalNotificationsService } from "../external-notifications.service";
import { IO } from "../../shared/io";
import { log_error } from "../../shared/utils";

/**
 * Assigns or removes a task assignee without a socket, inside the caller's transaction.
 *
 * The socket handler (`on_quick_assign_or_remove`) does the same work for a person clicking in the UI.
 * Time-off approval has no socket, and must undo every assignment change if a later step fails, so
 * it uses this: the writes (assignee row, `updated_at`, activity log) go through the given client,
 * and the side effects that cannot be rolled back (notifications, realtime) are returned as events
 * for `publishAssigneeChanges`, to be run only after COMMIT.
 */
export interface AssigneeChangeEvent {
  taskId: string;
  projectId: string;
  teamId: string;
  type: "ASSIGN" | "UNASSIGN";
  teamMemberId: string;
  /** users.id of the member, when they have a user account. */
  assigneeUserId: string | null;
}

/**
 * Returns null when nothing changed (assigning someone already on the task, removing someone who is
 * not): there is then nothing to log or notify, and the caller did not create that assignment.
 */
export async function applyTaskAssigneeChange(
  client: PoolClient,
  params: { taskId: string; teamMemberId: string; mode: "assign" | "remove"; actorUserId: string }
): Promise<AssigneeChangeEvent | null> {
  const { taskId, teamMemberId, mode, actorUserId } = params;

  // The task decides the project and team, never the caller (the same rule as the socket handler).
  const context = await client.query(
    `SELECT t.project_id, p.team_id
     FROM tasks t
     JOIN projects p ON p.id = t.project_id
     WHERE t.id = $1`,
    [taskId]
  );
  const task = context.rows[0];
  if (!task) throw new Error(`Task ${taskId} not found`);

  const assigned = `SELECT 1 FROM tasks_assignees WHERE task_id = $1 AND team_member_id = $2`;
  if (mode === "remove") {
    const existing = await client.query(`${assigned} FOR UPDATE`, [taskId, teamMemberId]);
    if (!existing.rows.length) return null;
  }

  const assignment = await runAssignOrRemove(
    { team_member_id: teamMemberId, project_id: task.project_id, task_id: taskId, reporter_id: actorUserId },
    mode === "assign",
    client
  );

  // The assign function ignores a duplicate. A row this transaction inserted carries its timestamp.
  if (mode === "assign") {
    const inserted = await client.query(`${assigned} AND created_at = transaction_timestamp()`, [taskId, teamMemberId]);
    if (!inserted.rows.length) return null;
  }

  // "Updated X ago" reflects the assignment change.
  await client.query(`UPDATE tasks SET updated_at = NOW() WHERE id = $1`, [taskId]);

  const member = await client.query(
    `SELECT user_id, name FROM team_member_info_view WHERE team_member_id = $1`,
    [teamMemberId]
  );

  await insertToActivityLogs({
    task_id: taskId,
    team_id: task.team_id,
    project_id: task.project_id,
    user_id: actorUserId,
    log_type: mode === "assign" ? IActivityLogChangeType.ASSIGN : IActivityLogChangeType.UNASSIGN,
    attribute_type: IActivityLogAttributeTypes.ASSIGNEES,
    old_value: mode === "assign" ? null : member.rows[0]?.user_id ?? null,
    new_value: mode === "assign" ? member.rows[0]?.user_id ?? null : null,
    next_string: member.rows[0]?.name ?? null,
    client,
  });

  return {
    taskId,
    projectId: task.project_id,
    teamId: task.team_id,
    type: mode === "assign" ? "ASSIGN" : "UNASSIGN",
    teamMemberId,
    assigneeUserId: assignment?.user_id ?? member.rows[0]?.user_id ?? null,
  };
}

/**
 * Notifications and realtime for assignment changes that were committed. Never throws: the
 * assignments are already saved, and a failed notification must not report the whole action as failed.
 */
export async function publishAssigneeChanges(events: AssigneeChangeEvent[], actorUserId: string): Promise<void> {
  if (!events.length) return;

  let actorName = "Unknown User";
  try {
    const result = await db.query(`SELECT name FROM users WHERE id = $1`, [actorUserId]);
    actorName = result.rows[0]?.name || actorName;
  } catch (error) {
    log_error(error);
  }

  for (const event of events) {
    try {
      if (event.assigneeUserId && event.assigneeUserId !== actorUserId) {
        await NotificationsService.createTaskUpdate(
          event.type,
          actorUserId,
          event.taskId,
          event.assigneeUserId,
          event.teamId
        );
      }
    } catch (error) {
      log_error(error);
    }
  }

  // One refetch ping per project, so Board and List pick the new assignees up.
  for (const projectId of new Set(events.map(event => event.projectId))) {
    IO.emitToProjectRoom(projectId, SocketEvents.PROJECT_UPDATES_AVAILABLE, {});
  }

  // Slack/Teams make outbound HTTP calls. Like the quick-assign path, they run after everything else
  // and are not awaited, so a slow integration cannot delay the refresh or the HTTP response.
  for (const event of events) {
    if (event.type !== "ASSIGN") continue;
    void Promise.resolve()
      .then(() =>
        ExternalNotificationsService.sendExternalNotifications(
          event.projectId,
          event.taskId,
          "task_assigned",
          actorName,
          undefined,
          actorUserId
        )
      )
      .catch(log_error);
  }
}
