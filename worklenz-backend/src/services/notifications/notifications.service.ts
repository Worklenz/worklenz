import db from "../../config/db";
import { IO } from "../../shared/io";
import { log_error, sanitizePlainText } from "../../shared/utils";
import { SocketEvents } from "../../socket.io/events";
import { ICreateNotificationRequest, IReceiver } from "./interfaces";
import WorklenzNotification from "./notification";
import { sendInvitationEmail } from "../../shared/email-templates";
import { IPassportSession } from "../../interfaces/passport-session";
import { NotificationTypes } from "./notification-types";

export class NotificationsService {
  public static TYPE_POP = 1;
  public static TYPE_EMAIL = 2;

  private static isAllowPopup(type: number) {
    return type & this.TYPE_POP;
  }

  private static isAllowEmail(type: number) {
    return type & this.TYPE_EMAIL;
  }

  private static isAllowBoth(type: number) {
    return this.isAllowPopup(type) && this.isAllowEmail(type);
  }

  public static async createTaskUpdate(
    type: string,
    reporterId: string,
    taskId: string,
    userId: string,
    teamId: string,
  ) {
    if (!userId || !taskId) return;
    try {
      const q =
        "SELECT notify_task_assignment_update($1, $2, $3, $4, $5) AS receiver;";
      const result = await db.query(q, [
        type,
        reporterId,
        taskId,
        userId,
        teamId,
      ]);
      const [data] = result.rows;
      const receiver = data.receiver || {};

      if (reporterId !== userId) {
        NotificationsService.sendNotification({
          ...receiver,
          user_id: userId,
        });
      }
    } catch (error) {
      log_error(error);
    }
  }

  /**
   * Send a "phase_task_assigned" in-app notification to the next phase's assignee.
   * Message: "A task has been assigned to you in [Phase Name]: [Task Name]"
   *
   * - Creates an in-app bell notification immediately
   * - Queues a task_updates row so the email cron job sends an email within ~10 min
   * - Pushes real-time socket NOTIFICATIONS_UPDATE so the bell updates instantly
   */
  public static async sendPhaseTaskAssignedNotification(params: {
    reporterUserId: string;
    assigneeUserId: string;
    taskId: string;
    taskName: string;
    phaseName: string;
    projectId: string;
    teamId: string;
  }): Promise<void> {
    const { reporterUserId, assigneeUserId, taskId, taskName, phaseName, projectId, teamId } = params;
    if (!assigneeUserId || !taskId || reporterUserId === assigneeUserId) return;
    try {
      const safePhaseName = sanitizePlainText(phaseName);
      const safeTaskName = sanitizePlainText(taskName);
      const message = `A task has been assigned to you in <b>${safePhaseName}</b>: <b>${safeTaskName}</b>`;

      const messageKey = "notifications.phaseTaskAssigned";
      const messageParams = { phase: safePhaseName, task: safeTaskName };

      // 1. In-app bell notification
      await db.query(`SELECT create_notification($1, $2, $3, $4, $5, $6, $7, $8) AS res;`,
        [assigneeUserId, teamId, taskId, projectId, message, messageKey, JSON.stringify(messageParams), "PHASE_TASK_ASSIGNED"]);

      // 2. Email queue (cron picks up within 10 min via get_task_updates)
      await db.query(
        `INSERT INTO task_updates (type, reporter_id, task_id, user_id, team_id, project_id)
         VALUES ($1, $2, $3, $4, $5, $6);`,
        [NotificationTypes.PHASE_TASK_ASSIGNED, reporterUserId, taskId, assigneeUserId, teamId, projectId]
      );

      // 3. Real-time socket push (user room — reliable across reconnects)
      const projectResult = await db.query(
        `SELECT p.name AS project_name, p.color_code FROM projects p WHERE p.id = $1;`, [projectId]);
      const projectRow = projectResult.rows[0];
      const teamResult = await db.query(`SELECT name FROM teams WHERE id = $1;`, [teamId]);
      const teamName = teamResult.rows[0]?.name || "";
      NotificationsService.sendNotification({
        user_id: assigneeUserId,
        team: teamName,
        team_id: teamId,
        message,
        message_key: messageKey,
        message_params: messageParams,
        notification_type_key: "PHASE_TASK_ASSIGNED",
        project: projectRow?.project_name,
        project_color: projectRow?.color_code,
        project_id: projectId,
        task_id: taskId,
      });
    } catch (error) {
      log_error(error);
    }
  }

  public static sendNotification(receiver: IReceiver): void {
    const documentId = receiver.message_params?.documentId;
    const mentionedDocumentId =
      receiver.notification_type_key === "PROJECT_DOCUMENT_MENTION" &&
      typeof documentId === "string" &&
      documentId
        ? encodeURIComponent(documentId)
        : null;
    // A document that is not in a project opens on the team Docs page.
    const url =
      receiver.url ??
      (receiver.project_id
        ? mentionedDocumentId
          ? `/worklenz/projects/${receiver.project_id}?tab=docs&doc=${mentionedDocumentId}`
          : `/worklenz/projects/${receiver.project_id}`
        : mentionedDocumentId
          ? `/worklenz/projects/docs?doc=${mentionedDocumentId}`
          : null);
    const notification = new WorklenzNotification(
      receiver.team,
      receiver.team_id,
      receiver.message,
      url,
    );

    if (receiver.message_key) {
      notification.setTranslation(
        receiver.message_key,
        receiver.message_params,
        receiver.notification_type_key
      );
    }

    if (receiver.project) {
      notification.setProject(receiver.project);
    }

    if (receiver.project_color) {
      notification.setColor(receiver.project_color);
    }

    if (receiver.task_id) {
      const params: Record<string, string> = {
        task: receiver.task_id,
        from: "notification",
      };
      if (receiver.comment_id) {
        params.comment = receiver.comment_id;
      }
      notification.setParams(params);
      notification.setTaskId(receiver.task_id);
    }


    if (receiver.project_id) {
      notification.setProjectId(receiver.project_id);
    }

    // Prefer the per-user room joined on connect — survives reconnects when
    // users.socket_id is NULL/stale. Fall back to direct socket emit for older callers.
    if (receiver.user_id) {
      IO.emitToRoom(
        `user:${receiver.user_id}`,
        SocketEvents.NOTIFICATIONS_UPDATE,
        notification,
      );
    } else if (receiver.receiver_socket_id) {
      IO.emit(
        SocketEvents.NOTIFICATIONS_UPDATE,
        receiver.receiver_socket_id,
        notification,
      );
    }
  }

  public static async sendNotificationToUser(
    userId: string,
    actorUserId: string | null,
    team: string,
    teamId: string,
    message: string,
  ): Promise<void> {
    if (!userId || userId === actorUserId) return;

    try {
      this.sendNotification({
        user_id: userId,
        message,
        team,
        team_id: teamId,
      });
    } catch (error) {
      log_error(error);
    }
  }

  public static async sendInvitation(
    userId: string,
    userName: string,
    teamName: string,
    teamId: string,
    teamMemberId: string,
    invitedUserId?: string,
  ) {
    // Sanitize user and team names to prevent XSS attacks in invitation notifications
    const safeName = sanitizePlainText(userName);
    const safeTeamName = sanitizePlainText(teamName);
    const message = `<b>${safeName}</b> has invited you to work with <b>${safeTeamName}</b>.`;
    const payload = { message, team: teamName, team_id: teamId };

    // Create a notification entry in the database if the invited user exists
    if (invitedUserId) {
      try {
        const q = "SELECT create_notification($1, $2, $3, $4, $5) AS res;";
        await db.query(q, [invitedUserId, teamId, null, null, message]);
      } catch (error) {
        log_error(error);
      }
    }

    IO.emitByTeamMemberId(
      teamMemberId,
      userId || null,
      SocketEvents.INVITATIONS_UPDATE,
      payload,
    );
  }

  public static async createNotification(request: ICreateNotificationRequest) {
    try {
      // `url` is only written when the caller supplies one (Client Portal notifications), so every
      // existing notification keeps working on a database that has not run the url migration yet.
      const urlColumn = request.url ? ", url" : "";
      const urlValue = request.url ? ", $10" : "";
      const q = `
        INSERT INTO user_notifications (
          message, user_id, team_id, task_id, project_id, comment_id,
          message_key, message_params, notification_type_key${urlColumn}
        )
        VALUES ($5, $1, $2, $3, $4, $6, $7, $8, $9${urlValue})
        RETURNING (SELECT name FROM teams WHERE id = $2) AS team,
                  (SELECT name FROM projects WHERE id = $4) AS project,
                  (SELECT color_code FROM projects WHERE id = $4) AS project_color;
      `;
      const result = await db.query(q, [
        request.userId,
        request.teamId,
        request.taskId,
        request.projectId,
        request.message,
        request.commentId ?? null,
        request.messageKey ?? null,
        request.messageParams ? JSON.stringify(request.messageParams) : null,
        request.notificationTypeKey ?? null,
        ...(request.url ? [request.url] : []),
      ]);
      const [response] = result.rows;

      // Always push real-time via user room when we know the recipient.
      // Do not gate on socketId — DB socket_id is often stale after silent reconnect.
      if (request.userId) {
        this.sendNotification({
          user_id: request.userId,
          receiver_socket_id: request.socketId,
          project: response?.project,
          message: request.message,
          message_key: request.messageKey,
          message_params: request.messageParams,
          notification_type_key: request.notificationTypeKey,
          project_color: response?.project_color,
          project_id: request.projectId as string,
          team: response?.team,
          team_id: request.teamId,
          task_id: request.taskId ?? undefined,
          comment_id: request.commentId ?? undefined,
          url: request.url,
        });
      }

    } catch (error) {
      log_error(error);
    }
  }

  public static sendTeamMembersInvitations(
    members: any[],
    user: IPassportSession,
    projectId?: string,
  ) {
    for (const member of members) {
      void sendInvitationEmail(
        !member.is_new,
        user,
        !member.is_new ? member.name : member.team_member_id,
        member.email,
        member.team_member_user_id,
        member.name || member.email?.split("@")[0],
        projectId,
      ).catch(log_error);

      if (member.team_member_id) {
        NotificationsService.sendInvitation(
          user.id as string,
          user.name as string,
          user.team_name as string,
          user.team_id as string,
          member.team_member_id,
          member.team_member_user_id, // Pass the invited user's ID
        );
      }

      member.id = member.team_member_id;
    }
  }
}
