import { isReadOnlyAssignmentError, readOnlyAssignmentError } from "../../shared/read-only-assignment";
import { Server, Socket } from "socket.io";
import { NotificationsService } from "../../services/notifications/notifications.service";
import { SocketEvents } from "../events";
import { 
  getLoggedInUserIdFromSocket, 
  notifyProjectUpdates 
} from "../util";
import { logMemberAssignment } from "../../services/activity-logs/activity-logs.service";
import { getAssignees, runAssignOrRemove } from "./on-quick-assign-or-remove";
import { ExternalNotificationsService } from "../../services/external-notifications.service";
import db from "../../config/db";
import { log_error } from "../../shared/utils";
import {verifyNonGuestTaskAccessSocket, logUnauthorizedSocketAccess} from "../authorization";
import {isTaskCreationRestricted} from "../../shared/task-creation-restriction";

interface TaskAssigneesChangeData {
  task_id: string;
  team_id: string;
  team_member_id: string[];
  project_id: string;
  reporter_id: string;
  mode: number; // 0 for assign, 1 for unassign
}

export async function on_task_assignees_change(
  _io: Server, 
  socket: Socket, 
  rawData?: string
): Promise<void> {
  try {
    if (!rawData) {
      throw new Error("No data provided.");
    }

    const body: TaskAssigneesChangeData = JSON.parse(rawData);
    
    const hasAccess = await verifyNonGuestTaskAccessSocket(socket, body.task_id);
    if (!hasAccess) {
      logUnauthorizedSocketAccess(socket, 'TASK_ASSIGNEES_CHANGE', 'task', body.task_id);
      return;
    }

    // Check restrict_task_creation before allowing assignment changes
    const userId = getLoggedInUserIdFromSocket(socket);
    if (userId && body.project_id) {
      const restricted = await isTaskCreationRestricted(userId, body.project_id);
      if (restricted) {
        socket.emit(SocketEvents.TASK_ASSIGNEES_CHANGE.toString(), {
          error: true,
          message: "Task assignment is restricted to Admins, Team Leads, and Project Managers only."
        });
        return;
      }
    }

    if (!Array.isArray(body.team_member_id)) throw new Error("Invalid assignee IDs");
    const newAssignees = [...new Set(body.team_member_id)];
    const changes: { memberId: string; assigned: boolean; recipient?: string }[] = [];
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Replace the set atomically, including when one addition is ineligible.
      await client.query("SELECT id FROM tasks WHERE id = $1 FOR UPDATE", [body.task_id]);
      const previous = await getAssignees(body.task_id, client);
      const previousIds = previous.flatMap(assignee => assignee.team_member_id ? [assignee.team_member_id] : []);
      for (const memberId of previousIds.filter(id => !newAssignees.includes(id))) {
        changes.push({ memberId, assigned: false });
      }
      for (const memberId of newAssignees.filter(id => !previousIds.includes(id))) {
        changes.push({ memberId, assigned: true });
      }
      for (const change of changes) {
        const assignment = await runAssignOrRemove({ ...body, team_member_id: change.memberId }, change.assigned, client);
        change.recipient = assignment?.user_id;
      }
      await client.query("UPDATE tasks SET updated_at = NOW() WHERE id = $1", [body.task_id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    for (const { memberId, assigned, recipient } of changes) {
      const type = assigned ? "ASSIGN" : "UNASSIGN";
      logMemberAssignment({
        task_id: body.task_id, socket, new_value: memberId,
        old_value: assigned ? null : memberId, assign_type: type
      });
      if (userId && recipient && userId !== recipient) {
        NotificationsService.createTaskUpdate(type, userId, body.task_id, recipient, body.team_id);
      }
    }
    notifyProjectUpdates(socket, body.task_id);

    // Send external notifications (Slack, Teams) if there were assignments
    if (changes.some(change => change.assigned)) {
      try {
        const userQuery = `SELECT name FROM users WHERE id = $1`;
        const userResult = await db.query(userQuery, [userId]);
        const userName = userResult.rows[0]?.name || "Unknown User";
        
        await ExternalNotificationsService.sendExternalNotifications(
          body.project_id,
          body.task_id,
          "task_assigned",
          userName,
          undefined,
          userId
        );
      } catch (notifError) {
        log_error("Error sending external notifications:", notifError);
        // Don't throw - continue even if notifications fail
      }
    }

    // Emit updated assignee list (include task_id so the frontend can update the correct task)
    socket.emit(SocketEvents.TASK_ASSIGNEES_CHANGE.toString(), { task_id: body.task_id, assigneeIds: newAssignees });
  } catch (error) {
    if (isReadOnlyAssignmentError(error)) {
      socket.emit(SocketEvents.TASK_ASSIGNEES_CHANGE.toString(), readOnlyAssignmentError);
      return;
    }
    log_error(error);
  }
}
