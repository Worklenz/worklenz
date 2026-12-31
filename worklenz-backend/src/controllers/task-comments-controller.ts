import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { NotificationsService } from "../services/notifications/notifications.service";
import { decodeHtmlEntities, escapeRegExp, htmlToPlainText, humanFileSize, log_error, megabytesToBytes, sanitizeCommentContent, sanitizePlainText, toActivityLogPlainText } from "../shared/utils";
import { HTML_TAG_REGEXP } from "../shared/constants";
import { getBaseUrl } from "../cron_jobs/helpers";
import { ICommentEmailNotification } from "../interfaces/comment-email-notification";
import { sendTaskComment } from "../shared/email-notifications";
import { getRootDir, uploadBase64, deleteObject, getKey, getTaskAttachmentKey, createPresignedUrlWithClient } from "../shared/storage";
import { addAttachmentLinks } from "../shared/attachment-links";
import { getFreePlanSettings, getUsedStorage } from "../shared/paddle-utils";
import { ExternalNotificationsService } from "../services/external-notifications.service";
import { syncCommentLinks, deleteCommentLinks } from "../shared/url-extractor";
import { SocketEvents } from "../socket.io/events";
import { IO } from "../shared/io";
import { logCommentActivity } from "../services/activity-logs/activity-logs.service";
import { IActivityLogChangeType } from "../services/activity-logs/interfaces";

interface ITaskAssignee {
  team_member_id: string;
  project_member_id: string;
  name: string;
  email_notifications_enabled: string;
  avatar_url: string;
  user_id: string;
  email: string;
  socket_id: string;
  team_id: string;
  user_name: string;
}

interface IMailConfig {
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

async function cleanupUploadedCommentAttachments(storageKeys: string[]): Promise<void> {
  for (const storageKey of storageKeys) {
    try {
      const deleted = await deleteObject(storageKey);
      if (!deleted) {
        log_error(`Failed to clean up task comment attachment: ${storageKey}`);
      }
    } catch (error) {
      log_error("Failed to clean up task comment attachment:", error);
    }
  }
}

interface IMention {
  team_member_id: string;
  name: string;
}

async function getAssignees(taskId: string): Promise<Array<ITaskAssignee>> {
  const result1 = await db.query("SELECT get_task_assignees($1) AS assignees;", [taskId]);
  const [d] = result1.rows;
  return d.assignees || [];
}

export default class TaskCommentsController extends WorklenzControllerBase {

  /**
   * Notify clients in the task's project room that comments changed so open
   * Task Drawers can refresh. Same room as PROJECT_UPDATES_AVAILABLE
   * (socket.join(projectId)); payload stays the task id.
   */
  private static emitTaskCommentsUpdated(projectId: string | undefined, taskId: string | undefined) {
    if (!projectId || !taskId) return;
    try {
      IO.getInstance()?.to(projectId).emit(SocketEvents.TASK_COMMENTS_UPDATED.toString(), taskId);
    } catch (e) {
      log_error(e);
    }
  }

  private static replaceContent(messageContent: string, mentions: IMention[]) {
    const mentionNames = mentions.map(mention => mention.name);

    const replacedContent = mentionNames.reduce(
      (content, mentionName, index) => {
        const regex = new RegExp(`@${escapeRegExp(mentionName)}`, "g");
        return content.replace(regex, `{${index}}`);
      },
      messageContent
    );

    return replacedContent;
  }

  private static restoreMentionPlaceholders(content: string, mentions: IMention[]): string {
    if (!mentions || mentions.length === 0) return content;

    // Convert placeholder formats ({0}, [0]) to @name. TipTap HTML already
    // embeds @name in mention spans, so those pass through unchanged.
    let restoredContent = content;
    mentions.forEach((mention, index) => {
      restoredContent = restoredContent
        .replace(new RegExp(`\\{${index}\\}`, "g"), `@${mention.name}`)
        .replace(new RegExp(`\\[${index}\\]`, "g"), `@${mention.name}`);
    });

    return restoredContent;
  }

  /** Strip rich-text/mention HTML so email clients show readable plain text. */
  private static toEmailCommentText(content: string): string {
    return htmlToPlainText(content || "");
  }

  /** Plain-text snippet stored on activity logs for comment create/update/delete. */
  private static toActivityLogCommentText(content: string | null | undefined): string | null {
    return toActivityLogPlainText(content);
  }

  private static async getUserDataByTeamMemberId(senderUserId: string, teamMemberId: string, projectId: string) {
    const q = `
      SELECT id,
             socket_id,
             users.name AS user_name,
             users.email,
             (SELECT email_notifications_enabled
              FROM notification_settings
              WHERE notification_settings.team_id = (SELECT team_id FROM team_members WHERE id = $2)
                AND notification_settings.user_id = users.id) AS email_notifications_enabled,
             (SELECT name FROM teams WHERE id = (SELECT team_id FROM team_members WHERE id = $2)) AS team,
             (SELECT name FROM projects WHERE id = $3) AS project,
             (SELECT color_code FROM projects WHERE id = $3) AS project_color
      FROM users
      WHERE id != $1
        AND id IN (SELECT user_id FROM team_members WHERE id = $2)
        AND users.is_deleted IS NOT TRUE;
    `;
    const result = await db.query(q, [senderUserId, teamMemberId, projectId]);
    const [data] = result.rows;
    return data;
  }

  private static async updateComment(commentId: string, messageId: string) {
    if (!commentId || !messageId) return;
    try {
      await db.query("UPDATE task_comments SET ses_message_id = $2 WHERE id = $1;", [commentId, messageId]);
    } catch (e) {
      log_error(e);
    }
  }

  private static async sendMail(config: IMailConfig) {
    // Names are stored HTML-escaped via sanitizePlainText; decode before Pug
    // re-escapes them so & < > render as characters, not &amp; &lt; &gt;.
    const subject = decodeHtmlEntities(config.message.replace(HTML_TAG_REGEXP, ""));
    const taskUrl = `${getBaseUrl()}/worklenz/projects/${config.projectId}?tab=tasks-list&task=${config.taskId}&from=notification&focus=comments`;
    const settingsUrl = `${getBaseUrl()}/worklenz/settings/notifications`;

    const data: ICommentEmailNotification = {
      greeting: `Hi ${decodeHtmlEntities(config.receiverName || "")}`,
      summary: subject,
      team: decodeHtmlEntities(config.teamName || ""),
      project_name: decodeHtmlEntities(config.projectName || ""),
      comment: this.toEmailCommentText(config.content),
      task: decodeHtmlEntities(config.taskName || ""),
      settings_url: settingsUrl,
      task_url: taskUrl,
    };

    const messageId = await sendTaskComment(config.receiverEmail, data);
    if (messageId) {
      void TaskCommentsController.updateComment(config.commentId, messageId);
    }
  }

  @HandleExceptions()
  public static async create(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    req.body.user_id = req.user?.id;
    req.body.team_id = req.user?.team_id;
    const { mentions, attachments, task_id } = req.body;

    let commentContent = req.body.content || '';
    let restoredContentForEmail = commentContent; // Keep original for email restoration

    if (mentions.length > 0) {
      // Restore mention placeholders for email display (convert [0], [1] to actual names)
      restoredContentForEmail = this.restoreMentionPlaceholders(commentContent, mentions);
      restoredContentForEmail = sanitizeCommentContent(restoredContentForEmail);

      commentContent = this.replaceContent(commentContent, mentions);
      commentContent = sanitizeCommentContent(commentContent);
    } else {
      restoredContentForEmail = sanitizeCommentContent(commentContent);
    }

    req.body.content = commentContent;

    const q = `SELECT create_task_comment($1) AS comment;`;
    const client = await db.connect();
    let transactionStarted = false;
    let response: {
      id: string;
      content: string;
      task_name: string;
      project_id: string;
      project_name: string;
      team_name: string;
    };
    let commentId: string;
    const attachmentRows: Array<{ id: string; type: string }> = [];
    const uploadedStorageKeys: string[] = [];
    let attachmentUploadFailed = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      const result = await client.query(q, [JSON.stringify(req.body)]);
      response = result.rows[0].comment;
      commentId = response.id;

      for (const attachment of attachments) {
        const attachmentResult = await client.query(
          `INSERT INTO task_comment_attachments (name, type, size, task_id, comment_id, team_id, project_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, type;`,
          [
            attachment.file_name,
            attachment.file_name.split(".").pop(),
            attachment.size,
            task_id,
            commentId,
            req.user?.team_id,
            attachment.project_id,
          ]
        );
        const [attachmentRow] = attachmentResult.rows;
        attachmentRows.push({ id: attachmentRow.id, type: attachmentRow.type });
      }

      for (let index = 0; index < attachments.length; index++) {
        const attachment = attachments[index];
        const attachmentRow = attachmentRows[index];
        if (!attachmentRow?.id) {
          attachmentUploadFailed = true;
          throw new Error("Attachment upload failed");
        }

        const storageKey = getTaskAttachmentKey(
          req.user?.team_id as string,
          attachment.project_id,
          task_id,
          commentId,
          attachmentRow.id,
          attachmentRow.type
        );
        uploadedStorageKeys.push(storageKey);
        const s3Url = await uploadBase64(attachment.file, storageKey);
        if (!s3Url) {
          attachmentUploadFailed = true;
          throw new Error("Attachment upload failed");
        }
      }

      await client.query(
        `UPDATE tasks
         SET updated_at = GREATEST(updated_at, statement_timestamp())
         WHERE id = $1;`,
        [task_id]
      );

      await client.query("COMMIT");
      transactionStarted = false;
    } catch (error) {
      try {
        if (transactionStarted) {
          await client.query("ROLLBACK");
          transactionStarted = false;
        }
      } finally {
        await cleanupUploadedCommentAttachments(uploadedStorageKeys);
      }
      if (attachmentUploadFailed) {
        return res.status(200).send(new ServerResponse(false, null, "Attachment upload failed"));
      }
      throw error;
    } finally {
      client.release();
    }

    const safeName = sanitizePlainText(req.user?.name || "Unknown User");
    const mentionMessage = `<b>${safeName}</b> has mentioned you in a comment on <b>${response.task_name}</b> (${response.team_name})`;
    const assignees = await getAssignees(req.body.task_id);
    const commentMessage = `<b>${safeName}</b> added a comment on <b>${response.task_name}</b> (${response.team_name})`;

    for (const member of assignees || []) {
      if (member.user_id && member.user_id === req.user?.id) continue;

      void NotificationsService.createNotification({
        userId: member.user_id,
        teamId: req.user?.team_id as string,
        socketId: member.socket_id,
        message: commentMessage,
        messageKey: "notifications.commentAdded",
        messageParams: { user: safeName, task: response.task_name },
        notificationTypeKey: "COMMENT_ADDED",
        taskId: req.body.task_id,
        projectId: response.project_id,
        commentId: commentId,
      });


      if (member.email_notifications_enabled)
        await this.sendMail({
          message: commentMessage,
          receiverEmail: member.email,
          receiverName: member.name,
          content: restoredContentForEmail,
          commentId: response.id,
          projectId: response.project_id,
          taskId: req.body.task_id,
          teamName: response.team_name,
          projectName: response.project_name,
          taskName: response.task_name
        });
    }

    const senderUserId = req.user?.id as string;

    for (const mention of mentions) {
      if (mention) {
        const member = await this.getUserDataByTeamMemberId(senderUserId, mention.team_member_id, response.project_id);
        if (member) {
          NotificationsService.sendNotification({
            team: member.team,
            receiver_socket_id: member.socket_id,
            message: mentionMessage,
            message_key: "notifications.mentionedInComment",
            message_params: { user: safeName, task: response.task_name },
            notification_type_key: "COMMENT_MENTION",
            task_id: req.body.task_id,
            project_id: response.project_id,
            project: member.project,
            project_color: member.project_color,
            team_id: req.user?.team_id as string
          });

          if (member.email_notifications_enabled)
            await this.sendMail({
              message: mentionMessage,
              receiverEmail: member.email,
              receiverName: member.user_name,
              content: restoredContentForEmail,
              commentId: response.id,
              projectId: response.project_id,
              taskId: req.body.task_id,
              teamName: response.team_name,
              projectName: response.project_name,
              taskName: response.task_name
            });
        }
      }
    }

    const avatarQuery = `SELECT avatar_url FROM users WHERE id = $1`;
    const avatarResult = await db.query(avatarQuery, [req.user?.id]);
    const avatarUrl = avatarResult.rows[0]?.avatar_url || "";

    const commentQuery = `SELECT created_at FROM task_comments WHERE id = $1`;
    const commentResult = await db.query(commentQuery, [response.id]);
    const commentData = commentResult.rows[0];

    const attachmentsQuery = `SELECT id, name, type, size FROM task_comment_attachments WHERE comment_id = $1`;
    const attachmentsResult = await db.query(attachmentsQuery, [response.id]);
    const commentAttachments = attachmentsResult.rows.map((att: any) => ({
      id: att.id,
      name: att.name,
      type: att.type,
      size: att.size
    }));

    const commentdata = {
      attachments: commentAttachments,
      avatar_url: avatarUrl,
      content: req.body.content,
      created_at: commentData?.created_at || new Date().toISOString(),
      edit: false,
      id: response.id,
      member_name: req.user?.name || "",
      mentions: mentions || [],
      rawContent: req.body.content,
      reactions: {},
      team_member_id: req.user?.team_member_id || "",
      user_id: req.user?.id || ""
    };

    try {
      await ExternalNotificationsService.sendExternalNotifications(
        response.project_id,
        req.body.task_id,
        "comment_added",
        req.user?.name || "Unknown User",
        undefined,
        req.user?.id
      );
    } catch (notifError) {
      log_error("Error sending external notifications for comment:", notifError);
    }

    void syncCommentLinks(response.project_id, task_id, commentId, req.user?.team_id as string, commentContent, req.user?.id);

    await logCommentActivity({
      task_id,
      user_id: req.user?.id,
      team_id: req.user?.team_id,
      log_type: IActivityLogChangeType.CREATE,
      old_value: null,
      new_value: this.toActivityLogCommentText(commentContent),
    });

    this.emitTaskCommentsUpdated(response.project_id, task_id);

    return res.status(200).send(new ServerResponse(true, commentdata));
  } // ← end of create()

  @HandleExceptions()
  public static async update(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const commentId = req.params.id;

    let commentContent = req.body.content || '';
    const mentions: IMention[] = req.body.mentions || [];
    let restoredContentForEmail = commentContent; // Keep original for email restoration

    if (mentions.length > 0) {
      commentContent = this.replaceContent(commentContent, mentions);
      commentContent = sanitizeCommentContent(commentContent);
      // Restore from original (unsanitized) content for email
      restoredContentForEmail = sanitizeCommentContent(restoredContentForEmail);
    } else {
      restoredContentForEmail = sanitizeCommentContent(commentContent);
    }

    const client = await db.connect();
    let transactionStarted = false;
    let previousCommentContent: string | null = null;
    let updatedComment: {
      id: string;
      task_id: string;
      user_id: string;
      team_member_id: string;
      created_at: string;
      updated_at: string;
    };

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      const updateCommentQ = `
        UPDATE task_comments
        SET updated_at = NOW(),
            is_edited = TRUE,
            is_deleted = CASE
              WHEN is_deleted_by_attachment_cleanup AND ($3 OR $4) THEN FALSE
              WHEN NOT $3 AND NOT $4 THEN TRUE
              ELSE is_deleted
            END,
            is_deleted_by_attachment_cleanup = CASE
              WHEN is_deleted_by_attachment_cleanup AND ($3 OR $4) THEN FALSE
              WHEN NOT $3 AND NOT $4 AND is_deleted IS NOT TRUE THEN TRUE
              ELSE is_deleted_by_attachment_cleanup
            END
        WHERE id = $1
          AND user_id = $2
        RETURNING id, task_id, user_id, team_member_id, created_at, updated_at;
      `;

      const commentLockResult = await client.query(
        `SELECT id,
                (SELECT text_content
                 FROM task_comment_contents
                 WHERE comment_id = task_comments.id
                 LIMIT 1) AS text_content
         FROM task_comments
         WHERE id = $1 AND user_id = $2
         FOR UPDATE;`,
        [commentId, req.user?.id]
      );
      if ((commentLockResult.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(200).send(new ServerResponse(false, null, "Comment not found or you don't have permission to edit it"));
      }
      previousCommentContent = commentLockResult.rows[0]?.text_content as string | null;

      const attachmentsResult = await client.query(
        `SELECT EXISTS (
           SELECT 1 FROM task_comment_attachments WHERE comment_id = $1
         ) AS has_attachments;`,
        [commentId]
      );
      const hasText = Boolean(htmlToPlainText(commentContent));
      const hasAttachments = Boolean(attachmentsResult.rows[0]?.has_attachments);
      const updateResult = await client.query(updateCommentQ, [
        commentId,
        req.user?.id,
        hasText,
        hasAttachments,
      ]);

      updatedComment = updateResult.rows[0];

      await client.query(
        `UPDATE tasks
         SET updated_at = GREATEST(updated_at, statement_timestamp())
         WHERE id = $1;`,
        [updatedComment.task_id]
      );
      await client.query(
        `INSERT INTO task_comment_contents (index, comment_id, text_content)
         VALUES (0, $1, $2)
         ON CONFLICT (comment_id) DO UPDATE SET text_content = EXCLUDED.text_content;`,
        [commentId, commentContent]
      );

      await client.query("COMMIT");
      transactionStarted = false;
    } catch (error) {
      if (transactionStarted) {
        await client.query("ROLLBACK");
      }
      throw error;
    } finally {
      client.release();
    }

    // ✅ Update mentions — replace existing ones with the new set
    await db.query(`DELETE FROM task_comment_mentions WHERE comment_id = $1;`, [commentId]);
    if (mentions.length > 0) {
      for (let i = 0; i < mentions.length; i++) {
        const mention = mentions[i];
        if (mention?.team_member_id) {
          await db.query(
            `INSERT INTO task_comment_mentions (comment_id, mentioned_index, mentioned_by, informed_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT DO NOTHING;`,
            [commentId, i, req.user?.id, mention.team_member_id]
          );
        }
      }
    }

    // ✅ Send email notifications for mentions
    if (mentions.length > 0) {
      // Get task details for email
      const taskDetailsQ = `
        SELECT id, name AS task_name, project_id, 
               (SELECT name FROM projects WHERE id = tasks.project_id) AS project_name,
               (SELECT name FROM teams WHERE id = (SELECT team_id FROM projects WHERE id = tasks.project_id)) AS team_name
        FROM tasks
        WHERE id = $1;
      `;
      const taskDetailsResult = await db.query(taskDetailsQ, [updatedComment.task_id]);
      const taskDetails = taskDetailsResult.rows[0];

      if (taskDetails) {
        const safeName = sanitizePlainText(req.user?.name || "Unknown User");
        const mentionMessage = `<b>${safeName}</b> has mentioned you in an updated comment on <b>${taskDetails.task_name}</b> (${taskDetails.team_name})`;
        const senderUserId = req.user?.id as string;

        for (const mention of mentions) {
          if (mention) {
            const member = await this.getUserDataByTeamMemberId(senderUserId, mention.team_member_id, taskDetails.project_id);
            if (member && member.email_notifications_enabled) {
              await this.sendMail({
                message: mentionMessage,
                receiverEmail: member.email,
                receiverName: member.user_name,
                content: restoredContentForEmail,
                commentId: commentId,
                projectId: taskDetails.project_id,
                taskId: updatedComment.task_id,
                teamName: taskDetails.team_name,
                projectName: taskDetails.project_name,
                taskName: taskDetails.task_name
              });
            }
          }
        }
      }
    }

    const projectRow = await db.query(`SELECT project_id FROM tasks WHERE id = $1`, [updatedComment.task_id]);
    if (projectRow.rows[0]) {
      void syncCommentLinks(projectRow.rows[0].project_id, updatedComment.task_id, commentId, req.user?.team_id as string, commentContent, req.user?.id);
    }

    await logCommentActivity({
      task_id: updatedComment.task_id,
      user_id: req.user?.id,
      team_id: req.user?.team_id,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: this.toActivityLogCommentText(previousCommentContent),
      new_value: this.toActivityLogCommentText(commentContent),
    });

    this.emitTaskCommentsUpdated(projectRow.rows[0]?.project_id, updatedComment.task_id);

    return res.status(200).send(new ServerResponse(true, {
      id: updatedComment.id,
      task_id: updatedComment.task_id,
      content: commentContent,
      is_edited: true,
      updated_at: updatedComment.updated_at,
    }));
  } // ← end of update()

  @HandleExceptions()
  public static async getByTaskId(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const result = await TaskCommentsController.getTaskComments(req.params.id);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  private static async getTaskComments(taskId: string) {
    const q = `SELECT task_comments.id,
                    tc.text_content AS content,
                    task_comments.user_id,
                    task_comments.team_member_id,
                    task_comments.task_id,
                    task_comments.is_edited,
                    task_comments.is_deleted,
                    (SELECT name FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id) AS member_name,
                    u.avatar_url,
                    task_comments.created_at,
                    task_comments.updated_at,
                    (SELECT COALESCE(JSON_AGG(rec), '[]'::JSON)
                      FROM (SELECT tmiv.name AS user_name,
                                  tmiv.email AS user_email
                            FROM task_comment_mentions tcm
                                    LEFT JOIN team_member_info_view tmiv ON tcm.informed_by = tmiv.team_member_id
                            WHERE tcm.comment_id = task_comments.id) rec) AS mentions,
                    (SELECT JSON_OBJECT_AGG(
                            reaction_type,
                            JSON_BUILD_OBJECT(
                                'count', count,
                                'reacted_members', reacted_members,
                                'reacted_member_ids', reacted_member_ids
                            )
                        )
                      FROM (
                          SELECT
                              tcr.reaction_type,
                              COUNT(*) as count,
                              COALESCE(JSON_AGG(tmiv.name), '[]'::JSON) as reacted_members,
                              COALESCE(JSON_AGG(tmiv.team_member_id), '[]'::JSON) as reacted_member_ids
                          FROM task_comment_reactions tcr
                          JOIN team_member_info_view tmiv ON tcr.team_member_id = tmiv.team_member_id
                          WHERE tcr.comment_id = task_comments.id
                          GROUP BY tcr.reaction_type
                      ) reactions
                    ) AS reactions,
                    (SELECT COALESCE(JSON_AGG(rec), '[]'::JSON)
                      FROM (SELECT id, created_at, name, size, type, (CONCAT($2::TEXT, '/', team_id, '/', project_id, '/', task_id, '/', comment_id, '/', id, '.', type)) AS key
                            FROM task_comment_attachments tca
                            WHERE tca.comment_id = task_comments.id) rec) AS attachments
              FROM task_comments
                      LEFT JOIN task_comment_contents tc ON task_comments.id = tc.comment_id
                      INNER JOIN team_members tm ON task_comments.team_member_id = tm.id
                      LEFT JOIN users u ON tm.user_id = u.id
              WHERE task_comments.task_id = $1
              ORDER BY task_comments.created_at;`;
    const result = await db.query(q, [taskId, getRootDir()]);

    for (const comment of result.rows) {
      if (!comment.content) comment.content = "";
      comment.rawContent = comment.content;

      // Soft-deleted comments: wipe content so the frontend shows the placeholder
      if (comment.is_deleted) {
        comment.content = "";
        comment.rawContent = "";
        comment.attachments = [];
        comment.mentions = [];
        continue;
      }

      comment.content = comment.content.replace(/\n/g, "</br>");
      comment.edit = false;
      const { mentions } = comment;
      if (mentions.length > 0) {
        const placeHolders = comment.content.match(/{\d+}/g);
        if (placeHolders) {
          placeHolders.forEach((placeHolder: { match: (arg0: RegExp) => string[]; }) => {
            const index = parseInt(placeHolder.match(/\d+/)[0]);
            if (index >= 0 && index < comment.mentions.length) {
              comment.rawContent = comment.rawContent.replace(placeHolder, `@${comment.mentions[index].user_name}`);
              comment.content = comment.content.replace(placeHolder, `<span class="mentions"> @${comment.mentions[index].user_name} </span>`);
            }
          });
        }
      }

      for (const attachment of comment.attachments) {
        attachment.size = humanFileSize(attachment.size);
      }
      await addAttachmentLinks(comment.attachments);
    }

    return result;
  }

  @HandleExceptions()
  public static async deleteById(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Soft-delete: mark as deleted so the frontend can show "This message was deleted"
    const q = `
      UPDATE task_comments
      SET is_deleted = TRUE,
          is_deleted_by_attachment_cleanup = FALSE,
          updated_at = NOW()
      WHERE id = $1
        AND task_id = $2
        AND user_id = $3
      RETURNING id,
                (SELECT project_id FROM tasks WHERE id = task_comments.task_id) AS project_id,
                (SELECT text_content
                 FROM task_comment_contents
                 WHERE comment_id = task_comments.id
                 LIMIT 1) AS text_content;
    `;
    const result = await db.query(q, [req.params.id, req.params.taskId, req.user?.id || null]);
    if (result.rowCount) {
      void deleteCommentLinks(req.params.id);
      await logCommentActivity({
        task_id: req.params.taskId,
        user_id: req.user?.id,
        team_id: req.user?.team_id,
        log_type: IActivityLogChangeType.DELETE,
        old_value: this.toActivityLogCommentText(result.rows[0]?.text_content),
        new_value: null,
      });
      this.emitTaskCommentsUpdated(result.rows[0]?.project_id, req.params.taskId);
    }
    const rows = result.rows.map((row: { id: string }) => ({ id: row.id }));
    return res.status(200).send(new ServerResponse(true, rows));
  }
  @HandleExceptions()
  public static async deleteAttachmentById(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const client = await db.connect();
    let transactionStarted = false;
    let result;
    let taskId: string | undefined;
    let commentId: string | undefined;
    let projectId: string | undefined;
    let commentWasSoftDeleted = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      const lookupResult = await client.query(
        `SELECT tca.task_id,
                tca.comment_id,
                COALESCE(tca.project_id, t.project_id) AS project_id
         FROM task_comment_attachments tca
         LEFT JOIN tasks t ON t.id = tca.task_id
         WHERE tca.id = $1 AND tca.task_id = $2;`,
        [req.params.id, req.params.taskId]
      );

      taskId = lookupResult.rows[0]?.task_id;
      commentId = lookupResult.rows[0]?.comment_id;
      projectId = lookupResult.rows[0]?.project_id;

      if (commentId && taskId) {
        await client.query(
          `SELECT id
           FROM task_comments
           WHERE id = $1 AND task_id = $2 AND user_id = $3
           FOR UPDATE;`,
          [commentId, taskId, req.user?.id]
        );
      }

      result = await client.query(
        `DELETE FROM task_comment_attachments tca
         USING task_comments tc
         WHERE tca.id = $1
           AND tca.task_id = $2
           AND tc.id = tca.comment_id
           AND tc.task_id = tca.task_id
           AND tc.user_id = $3;`,
        [req.params.id, req.params.taskId, req.user?.id]
      );

      if ((result.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;
        return res.status(200).send(
          new ServerResponse(false, null, "Attachment not found or you don't have permission to delete it")
        );
      }

      if ((result.rowCount ?? 0) > 0 && commentId && taskId) {
        const contentResult = await client.query(
          `SELECT text_content
           FROM task_comment_contents
           WHERE comment_id = $1;`,
          [commentId]
        );
        const attachmentsResult = await client.query(
          `SELECT EXISTS (
             SELECT 1 FROM task_comment_attachments WHERE comment_id = $1
           ) AS has_attachments;`,
          [commentId]
        );
        const content = contentResult.rows[0]?.text_content ?? null;
        const hasText = Boolean(htmlToPlainText(content));
        const hasAttachments = Boolean(attachmentsResult.rows[0]?.has_attachments);

        if (!hasText && !hasAttachments && req.user?.id) {
          const softDeleteResult = await client.query(
            `UPDATE task_comments
             SET is_deleted = TRUE,
                 is_deleted_by_attachment_cleanup = TRUE,
                 updated_at = NOW()
             WHERE id = $1
               AND task_id = $2
               AND user_id = $3
               AND is_deleted IS NOT TRUE
             RETURNING id;`,
            [commentId, taskId, req.user.id]
          );
          commentWasSoftDeleted = (softDeleteResult.rowCount ?? 0) > 0;
          if (commentWasSoftDeleted) {
            await client.query(
              `DELETE FROM project_links
               WHERE source_comment_id = $1 OR source_project_comment_id = $1;`,
              [commentId]
            );
          }
        }
      }

      await client.query("COMMIT");
      transactionStarted = false;
    } catch (error) {
      if (transactionStarted) {
        await client.query("ROLLBACK");
      }
      throw error;
    } finally {
      client.release();
    }

    if ((result.rowCount ?? 0) > 0) {
      this.emitTaskCommentsUpdated(projectId, taskId);
    }

    return res.status(200).send(new ServerResponse(true, result.rows));
  }
  private static async checkIfAlreadyExists(commentId: string, teamMemberId: string | undefined, reaction_type: string) {
    if (!teamMemberId) return null;
    try {
      const q = `SELECT reaction_type FROM task_comment_reactions WHERE comment_id = $1 AND team_member_id = $2`;
      const result = await db.query(q, [commentId, teamMemberId]);
      if (result.rows.length > 0) {
        return result.rows[0].reaction_type;
      }
      return null;
    } catch (error) {
      log_error(error);
      return null;
    }
  }

  private static async getTaskCommentData(commentId: string) {
    if (!commentId) return;
    try {
      const q = `SELECT tc.user_id,
                      t.project_id,
                      t.name AS task_name,
                      (SELECT team_id FROM projects p WHERE p.id = t.project_id) AS team_id,
                      (SELECT name FROM teams te WHERE id = (SELECT team_id FROM projects p WHERE p.id = t.project_id)) AS team_name,
                      (SELECT u.socket_id FROM users u WHERE u.id = tc.user_id) AS socket_id,
                      (SELECT name FROM team_member_info_view tmiv WHERE tmiv.team_member_id = tcr.team_member_id) AS reactor_name
                FROM task_comments tc
                        LEFT JOIN tasks t ON t.id = tc.task_id
                        LEFT JOIN task_comment_reactions tcr ON tc.id = tcr.comment_id
                WHERE tc.id = $1;`;
      const result = await db.query(q, [commentId]);
      const [data] = result.rows;
      return data;
    } catch (error) {
      log_error(error);
    }
  }

  @HandleExceptions()
  public static async updateReaction(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { id } = req.params;
    const { reaction_type } = req.query;

    const validReactionTypes = ['like', 'love', 'celebrate', 'support', 'insightful', 'curious'];
    if (!validReactionTypes.includes(reaction_type as string)) {
      return res.status(400).send(new ServerResponse(false, null, "Invalid reaction type"));
    }

    // Access was checked for the comment, so its task is the only one whose comments may be returned.
    const taskResult = await db.query(
      `SELECT t.id, t.project_id FROM task_comments tc JOIN tasks t ON t.id = tc.task_id WHERE tc.id = $1`,
      [id]
    );
    const [task] = taskResult.rows;
    if (!task) return res.status(404).send(new ServerResponse(false, null, "Comment not found"));

    const existingReaction = await this.checkIfAlreadyExists(id, req.user?.team_member_id, reaction_type as string);

    if (existingReaction === reaction_type) {
      const deleteQ = `DELETE FROM task_comment_reactions WHERE comment_id = $1 AND team_member_id = $2;`;
      await db.query(deleteQ, [id, req.user?.team_member_id]);
    } else if (existingReaction) {
      const updateQ = `UPDATE task_comment_reactions SET reaction_type = $1 WHERE comment_id = $2 AND team_member_id = $3;`;
      await db.query(updateQ, [reaction_type, id, req.user?.team_member_id]);

      const getTaskCommentData = await TaskCommentsController.getTaskCommentData(id);
      const safeReactorName = sanitizePlainText(getTaskCommentData.reactor_name || "Unknown User");
      const commentMessage = `<b>${safeReactorName}</b> reacted to your comment on <b>${getTaskCommentData.task_name}</b> (${getTaskCommentData.team_name})`;

      if (getTaskCommentData && getTaskCommentData.user_id !== req.user?.id) {
        void NotificationsService.createNotification({
          userId: getTaskCommentData.user_id,
          teamId: req.user?.team_id as string,
          socketId: getTaskCommentData.socket_id,
          message: commentMessage,
          taskId: req.body.task_id,
          projectId: getTaskCommentData.project_id
        });
      }
    } else {
      const q = `INSERT INTO task_comment_reactions (comment_id, user_id, team_member_id, reaction_type) VALUES ($1, $2, $3, $4);`;
      await db.query(q, [id, req.user?.id, req.user?.team_member_id, reaction_type]);

      const getTaskCommentData = await TaskCommentsController.getTaskCommentData(id);
      const safeReactorName = sanitizePlainText(getTaskCommentData.reactor_name || "Unknown User");
      const commentMessage = `<b>${safeReactorName}</b> reacted to your comment on <b>${getTaskCommentData.task_name}</b> (${getTaskCommentData.team_name})`;

      if (getTaskCommentData && getTaskCommentData.user_id !== req.user?.id) {
        void NotificationsService.createNotification({
          userId: getTaskCommentData.user_id,
          teamId: req.user?.team_id as string,
          socketId: getTaskCommentData.socket_id,
          message: commentMessage,
          taskId: req.body.task_id,
          projectId: getTaskCommentData.project_id
        });
      }
    }

    const result = await TaskCommentsController.getTaskComments(task.id);
    this.emitTaskCommentsUpdated(task.project_id, task.id);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async createAttachment(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    req.body.user_id = req.user?.id;
    req.body.team_id = req.user?.team_id;
    const { attachments, task_id } = req.body;

    for (const attachment of attachments) {
      if (req.user?.subscription_status === "free" && req.user?.owner_id) {
        const limits = await getFreePlanSettings();
        const usedStorage = await getUsedStorage(req.user?.owner_id);
        if ((parseInt(usedStorage) + attachment.size) > megabytesToBytes(parseInt(limits.free_tier_storage))) {
          return res.status(200).send(new ServerResponse(false, [], `Sorry, the free plan cannot exceed ${limits.free_tier_storage}MB of storage.`));
        }
      }
    }

    const q = `INSERT INTO task_comments (user_id, team_member_id, task_id)
                  VALUES ($1, (SELECT id
                              FROM team_members
                              WHERE user_id = $1
                                AND team_id = $2::UUID), $3)
                  RETURNING id;`;
    const client = await db.connect();
    let transactionStarted = false;
    let commentId: string;
    const attachmentRows: Array<{ id: string; type: string }> = [];
    const uploadedStorageKeys: string[] = [];
    let attachmentUploadFailed = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;

      const commentResult = await client.query(q, [req.user?.id, req.user?.team_id, task_id]);
      const [data] = commentResult.rows;
      commentId = data.id;

      for (const attachment of attachments) {
        const attachmentResult = await client.query(
          `INSERT INTO task_comment_attachments (name, type, size, task_id, comment_id, team_id, project_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, type;`,
          [
            attachment.file_name,
            attachment.file_name.split(".").pop(),
            attachment.size,
            task_id,
            commentId,
            req.user?.team_id,
            attachment.project_id,
          ]
        );
        const [attachmentRow] = attachmentResult.rows;
        attachmentRows.push({ id: attachmentRow.id, type: attachmentRow.type });
      }

      for (let index = 0; index < attachments.length; index++) {
        const attachment = attachments[index];
        const attachmentRow = attachmentRows[index];
        if (!attachmentRow?.id) {
          attachmentUploadFailed = true;
          throw new Error("Attachment upload failed");
        }

        const storageKey = getTaskAttachmentKey(
          req.user?.team_id as string,
          attachment.project_id,
          task_id,
          commentId,
          attachmentRow.id,
          attachmentRow.type
        );
        uploadedStorageKeys.push(storageKey);
        const s3Url = await uploadBase64(attachment.file, storageKey);
        if (!s3Url) {
          attachmentUploadFailed = true;
          throw new Error("Attachment upload failed");
        }
      }

      await client.query("COMMIT");
      transactionStarted = false;
    } catch (error) {
      try {
        if (transactionStarted) {
          await client.query("ROLLBACK");
          transactionStarted = false;
        }
      } finally {
        await cleanupUploadedCommentAttachments(uploadedStorageKeys);
      }
      if (attachmentUploadFailed) {
        return res.status(200).send(new ServerResponse(false, null, "Attachment upload failed"));
      }
      throw error;
    } finally {
      client.release();
    }

    const assignees = await getAssignees(task_id);
    const taskDetailsResult = await db.query(
      `SELECT t.name AS task_name,
              t.project_id,
              p.name AS project_name,
              te.name AS team_name
       FROM tasks t
       LEFT JOIN projects p ON p.id = t.project_id
       LEFT JOIN teams te ON te.id = p.team_id
       WHERE t.id = $1;`,
      [task_id]
    );
    const taskDetails = taskDetailsResult.rows[0];
    const safeName = sanitizePlainText(req.user?.name || "Unknown User");
    const commentMessage = `<b>${safeName}</b> added a new attachment as a comment on <b>${taskDetails?.task_name}</b> (${taskDetails?.team_name})`;

    for (const member of assignees || []) {
      if (member.user_id && member.user_id === req.user?.id) continue;

      void NotificationsService.createNotification({
        userId: member.user_id,
        teamId: req.user?.team_id as string,
        socketId: member.socket_id,
        message: commentMessage,
        taskId: task_id,
        projectId: taskDetails?.project_id
      });

      if (member.email_notifications_enabled)
        await this.sendMail({
          message: commentMessage,
          receiverEmail: member.email,
          receiverName: member.name,
          content: req.body.content,
          commentId,
          projectId: taskDetails?.project_id,
          taskId: task_id,
          teamName: taskDetails?.team_name,
          projectName: taskDetails?.project_name,
          taskName: taskDetails?.task_name
        });
    }

    let attachmentProjectId = attachments?.[0]?.project_id as string | undefined;
    if (!attachmentProjectId && task_id) {
      attachmentProjectId = taskDetails?.project_id;
    }

    const attachmentNames = Array.isArray(attachments)
      ? attachments
          .map((a: { file_name?: string }) => (a.file_name ?? "").trim())
          .filter(Boolean)
          .join(", ")
      : "";

    await logCommentActivity({
      task_id,
      user_id: req.user?.id,
      team_id: req.user?.team_id,
      log_type: IActivityLogChangeType.CREATE,
      old_value: null,
      new_value: attachmentNames ? attachmentNames.slice(0, 200) : null,
    });

    this.emitTaskCommentsUpdated(attachmentProjectId, task_id);

    return res.status(200).send(new ServerResponse(true, []));
  }

  @HandleExceptions()
  public static async download(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const attachmentId = req.query.id as string | undefined;
    const filename = (req.query.file as string | undefined) || "download";
    const teamId = req.user?.team_id;

    if (!attachmentId || !teamId) {
      return res.status(400).send(new ServerResponse(false, null, "Attachment ID is required"));
    }

    const q = `
      SELECT team_id, project_id, task_id, comment_id, id, type
      FROM task_comment_attachments
      WHERE id = $1 AND team_id = $2;
    `;
    const result = await db.query(q, [attachmentId, teamId]);
    const [data] = result.rows;

    if (!data) {
      return res.status(404).send(new ServerResponse(false, null, "Attachment not found"));
    }

    const key = getTaskAttachmentKey(
      data.team_id,
      data.project_id,
      data.task_id,
      data.comment_id,
      data.id,
      data.type
    );
    const url = await createPresignedUrlWithClient(key, filename);
    return res.status(200).send(new ServerResponse(true, { url, expires_in: 3600 }));
  }

  /**
   * Resolves a comment short link to its task + project IDs.
   * Used by /worklenz/c/:commentId redirects.
   */
  @HandleExceptions()
  public static async resolveShortLink(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const commentId = req.params.id;
    const q = `
      SELECT tc.id AS comment_id,
             t.id AS task_id,
             t.project_id
      FROM task_comments tc
      INNER JOIN tasks t ON t.id = tc.task_id
      WHERE tc.id = $1
      LIMIT 1;
    `;
    const result = await db.query(q, [commentId]);
    const [row] = result.rows;

    if (!row?.task_id || !row?.project_id) {
      return res.status(404).send(new ServerResponse(false, null, "Comment not found"));
    }

    return res.status(200).send(
      new ServerResponse(true, {
        comment_id: row.comment_id,
        task_id: row.task_id,
        project_id: row.project_id,
      })
    );
  }

}
