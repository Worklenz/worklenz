import type { PoolClient } from "pg";
import db from "../config/db";
import { getBaseUrl } from "../cron_jobs/helpers";
import { HTML_TAG_REGEXP } from "../shared/constants";
import { sendTaskComment } from "../shared/email-notifications";
import { IO } from "../shared/io";
import { syncCommentLinks } from "../shared/url-extractor";
import { decodeHtmlEntities, htmlToPlainText, log_error, sanitizePlainText, toActivityLogPlainText } from "../shared/utils";
import { SocketEvents } from "../socket.io/events";
import { insertToActivityLogs } from "./activity-logs/activity-logs.service";
import { IActivityLogAttributeTypes, IActivityLogChangeType } from "./activity-logs/interfaces";
import { ExternalNotificationsService } from "./external-notifications.service";
import { NotificationsService } from "./notifications/notifications.service";

export interface ICreatedCommentResponse {
  id: string;
  content: string;
  task_name: string;
  project_id: string;
  project_name: string;
  team_name: string;
}

export interface CreateTaskCommentInTxInput {
  taskId: string;
  userId: string;
  teamId: string;
  content: string;
  mentions?: unknown[];
  /** Extra fields forwarded to `create_task_comment` (used by legacy controller). */
  extraBody?: Record<string, unknown>;
  /** Write the task_activity_logs row inside the same transaction. */
  logActivityInTx?: boolean;
}

/**
 * Inserts a task comment inside the caller's open transaction via the existing
 * PostgreSQL function `create_task_comment`, updates `tasks.updated_at`, and
 * optionally logs the COMMENT/CREATE activity row atomically.
 */
export async function createTaskCommentInTx(
  client: PoolClient,
  input: CreateTaskCommentInTxInput
): Promise<ICreatedCommentResponse> {
  const body: Record<string, unknown> = {
    ...(input.extraBody ?? {}),
    task_id: input.taskId,
    user_id: input.userId,
    team_id: input.teamId,
    content: input.content,
    mentions: input.mentions ?? [],
  };

  const result = await client.query(`SELECT create_task_comment($1) AS comment;`, [
    JSON.stringify(body),
  ]);
  const created = result.rows[0]?.comment as ICreatedCommentResponse | undefined;
  if (!created?.id) {
    throw new Error("Failed to create comment.");
  }

  await client.query(
    `UPDATE tasks
        SET updated_at = GREATEST(updated_at, statement_timestamp())
      WHERE id = $1;`,
    [input.taskId]
  );

  if (input.logActivityInTx) {
    await insertToActivityLogs({
      task_id: input.taskId,
      user_id: input.userId,
      team_id: input.teamId,
      project_id: created.project_id,
      attribute_type: IActivityLogAttributeTypes.COMMENT,
      log_type: IActivityLogChangeType.CREATE,
      old_value: null,
      new_value: toActivityLogPlainText(input.content),
      client,
    });
  }

  return created;
}

export interface ICommentEmail {
  message: string;
  receiverEmail: string;
  receiverName: string;
  content: string;
  commentId: string;
  projectId: string;
  taskId: string;
  teamName: string;
  projectName: string;
  taskName: string;
}

/** Emails one person about a comment and remembers the message ID on the comment. */
export async function sendCommentEmail(email: ICommentEmail): Promise<void> {
  // Names are stored HTML-escaped via sanitizePlainText; decode before Pug
  // re-escapes them so & < > render as characters, not &amp; &lt; &gt;.
  const messageId = await sendTaskComment(email.receiverEmail, {
    greeting: `Hi ${decodeHtmlEntities(email.receiverName || "")}`,
    summary: decodeHtmlEntities(email.message.replace(HTML_TAG_REGEXP, "")),
    team: decodeHtmlEntities(email.teamName || ""),
    project_name: decodeHtmlEntities(email.projectName || ""),
    comment: htmlToPlainText(email.content || ""),
    task: decodeHtmlEntities(email.taskName || ""),
    settings_url: `${getBaseUrl()}/worklenz/settings/notifications`,
    task_url: `${getBaseUrl()}/worklenz/projects/${email.projectId}?tab=tasks-list&task=${email.taskId}&from=notification&focus=comments`,
  });
  if (!messageId || !email.commentId) return;
  try {
    await db.query("UPDATE task_comments SET ses_message_id = $2 WHERE id = $1;", [email.commentId, messageId]);
  } catch (error) {
    log_error(error);
  }
}

export interface PublishTaskCommentEffectsInput {
  comment: ICreatedCommentResponse;
  taskId: string;
  userId: string;
  userName: string;
  teamId: string;
  content: string;
}

/**
 * Best-effort post-commit notifications, external notifications, link syncing,
 * and live room broadcast for a newly created task comment. Never throws.
 */
export async function publishTaskCommentCreatedEffects(
  input: PublishTaskCommentEffectsInput
): Promise<void> {
  const { comment, taskId, userId, userName, teamId, content } = input;
  const safeName = sanitizePlainText(userName || "Unknown User");
  const commentMessage = `<b>${safeName}</b> added a comment on <b>${comment.task_name}</b> (${comment.team_name})`;

  try {
    const assigneesResult = await db.query("SELECT get_task_assignees($1) AS assignees;", [taskId]);
    const assignees = (assigneesResult.rows[0]?.assignees || []) as Array<{
      user_id?: string;
      socket_id?: string;
      email?: string;
      name?: string;
      email_notifications_enabled?: boolean | string;
    }>;

    for (const member of assignees) {
      if (!member.user_id || member.user_id === userId) continue;

      void NotificationsService.createNotification({
        userId: member.user_id,
        teamId,
        socketId: member.socket_id as string,
        message: commentMessage,
        messageKey: "notifications.commentAdded",
        messageParams: { user: safeName, task: comment.task_name },
        notificationTypeKey: "COMMENT_ADDED",
        taskId,
        projectId: comment.project_id,
        commentId: comment.id,
      });

      if (member.email_notifications_enabled && member.email) {
        try {
          await sendCommentEmail({
            message: commentMessage,
            receiverEmail: member.email,
            receiverName: member.name || "",
            content,
            commentId: comment.id,
            projectId: comment.project_id,
            taskId,
            teamName: comment.team_name,
            projectName: comment.project_name,
            taskName: comment.task_name,
          });
        } catch (error) {
          log_error(error);
        }
      }
    }
  } catch (error) {
    log_error(error);
  }

  try {
    await ExternalNotificationsService.sendExternalNotifications(
      comment.project_id,
      taskId,
      "comment_added",
      userName || "Unknown User",
      undefined,
      userId
    );
  } catch (notifError) {
    log_error("Error sending external notifications for comment:", notifError);
  }

  try {
    void syncCommentLinks(comment.project_id, taskId, comment.id, teamId, content, userId);
  } catch (error) {
    log_error(error);
  }

  try {
    IO.getInstance()
      ?.to(comment.project_id)
      .emit(SocketEvents.TASK_COMMENTS_UPDATED.toString(), taskId);
  } catch (error) {
    log_error(error);
  }
}
