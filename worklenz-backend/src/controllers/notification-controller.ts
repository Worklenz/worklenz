import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { getColor } from "../shared/utils";
import { isValidUuid } from "../shared/validation-helpers";

// Set once the un.release_id column is found missing (Postgres 42703 =
// undefined_column) so later requests skip straight to the fallback query
// instead of re-attempting (and re-failing) the full one. Guards against the
// migration that adds this column lagging behind a deploy of this code -
// resets only on server restart, which a real migration-then-deploy triggers
// anyway.
let releaseIdColumnMissing = false;
// Same guard for user_notifications.url (Client Portal deep links), added by a later migration.
let urlColumnMissing = false;

/** A flag is off when it is off on any of the person's rows, matching how emails are muted. */
async function readTimesheetEmailSettings(userId?: string, organizationId?: string) {
  const result = await db.query(
    `SELECT COALESCE(BOOL_AND(timesheet_approval_emails), TRUE) AS timesheet_approval_emails,
            COALESCE(BOOL_AND(timesheet_reminder_emails), TRUE) AS timesheet_reminder_emails
       FROM notification_settings
      WHERE user_id = $1
        AND team_id IN (SELECT id FROM teams WHERE organization_id = $2)`,
    [userId, organizationId]
  );
  return result.rows[0];
}

export default class NotificationController extends WorklenzControllerBase {

  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const buildQuery = (includeReleaseId: boolean, includeUrl: boolean) => `
      SELECT un.id,
             un.message,
             un.message_key,
             un.message_params,
             un.notification_type_key,
             un.created_at,
             un.read,
             ${includeReleaseId ? "un.release_id," : ""}
             ${includeUrl ? "un.url," : ""}
             (SELECT name FROM teams WHERE id = un.team_id) AS team,
             (SELECT name FROM projects WHERE id = un.project_id) AS project,
             (SELECT color_code FROM projects WHERE id = un.project_id) AS color,
             un.project_id,
             t.id AS task_id,
             un.team_id,
             un.comment_id
      FROM user_notifications un
             LEFT JOIN tasks t ON un.task_id = t.id
      WHERE user_id = $1
        AND read = $2
        ${req.mcpAuth ? "AND un.team_id = $3" : ""}
      ORDER BY created_at DESC
      LIMIT 100;

    `;

    const params: unknown[] = [req.user?.id, req.query.filter === "Read"];
    if (req.mcpAuth) {
      params.push(req.mcpAuth.teamId);
    }

    // Retry without whichever newer column is missing (42703 = undefined_column), remembering it so
    // later requests skip straight to the working query.
    let result: { rows: any[] } | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await db.query(buildQuery(!releaseIdColumnMissing, !urlColumnMissing), params);
        break;
      } catch (error: any) {
        if (error?.code !== "42703" || attempt === 2) throw error;
        const message = String(error?.message ?? "");
        if (message.includes("release_id")) releaseIdColumnMissing = true;
        else if (message.includes("url")) urlColumnMissing = true;
        else {
          releaseIdColumnMissing = true;
          urlColumnMissing = true;
        }
      }
    }

    if (!result) throw new Error("Could not load notifications");

    const documentIdOf = (item: any): string | null => {
      if (item.notification_type_key !== "PROJECT_DOCUMENT_MENTION") return null;
      let params = item.message_params;
      if (typeof params === "string") {
        try {
          params = JSON.parse(params);
        } catch {
          params = null;
        }
      }
      const documentId = params?.documentId;
      return typeof documentId === "string" && isValidUuid(documentId) ? documentId : null;
    };

    // A mentioned document may have moved into or out of a project since the notification
    // was sent, so its link follows where the document is now, not the stored project.
    const documentIds = [...new Set(result.rows.map(documentIdOf).filter((id): id is string => !!id))];
    const documentProjects = new Map<string, string | null>();
    if (documentIds.length > 0) {
      const documents = await db.query(
        `SELECT id, project_id FROM project_documents WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
        [documentIds]
      );
      for (const row of documents.rows as Array<{ id: string; project_id: string | null }>) {
        documentProjects.set(row.id, row.project_id);
      }
    }

    for (const item of result.rows) {
      item.team_color = getColor(item.team_name);
      // A stored url (Client Portal notifications) opens its own item; every other notification
      // keeps the project link with the task / comment params.
      const hasOwnUrl = typeof item.url === "string" && item.url.length > 0;
      item.url = hasOwnUrl ? item.url : item.project_id ? `/worklenz/projects/${item.project_id}` : null;
      item.params = hasOwnUrl ? {} : { task: item.task_id, tab: "tasks-list", from: "notification" };
      if (!hasOwnUrl && item.comment_id) {
        item.params.comment = item.comment_id;
      }
      const documentId = documentIdOf(item);
      if (documentId) {
        // A deleted document falls back to the project it was mentioned in.
        const projectId = documentProjects.has(documentId) ? documentProjects.get(documentId) : item.project_id;
        // A document that is not in a project opens on the team Docs page.
        item.url = projectId
          ? `/worklenz/projects/${projectId}?tab=docs&doc=${documentId}`
          : `/worklenz/projects/docs?doc=${documentId}`;
        item.params = projectId
          ? { tab: "docs", doc: documentId, from: "notification" }
          : { doc: documentId, from: "notification" };
      }
    }


    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getSettings(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT email_notifications_enabled, popup_notifications_enabled, show_unread_items_count, daily_digest_enabled
      FROM notification_settings
      WHERE user_id = $1
        AND team_id = $2;
    `;
    const result = await db.query(q, [req.user?.id, req.user?.team_id]);
    const [data] = result.rows;

    const settings = {
      email_notifications_enabled: !!data?.email_notifications_enabled,
      popup_notifications_enabled: !!data?.popup_notifications_enabled,
      show_unread_items_count: !!data?.show_unread_items_count,
      daily_digest_enabled: !!data?.daily_digest_enabled
    };

    return res.status(200).send(new ServerResponse(true, settings));
  }

  /**
   * The two timesheet email switches. They are per person per organization, so they are written to all
   * of the person's notification_settings rows there. Rejection emails are not affected by either.
   */
  @HandleExceptions()
  public static async getTimesheetEmailSettings(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const settings = await readTimesheetEmailSettings(req.user?.id, req.user?.organization_id);
    return res.status(200).send(new ServerResponse(true, settings));
  }

  @HandleExceptions()
  public static async updateTimesheetEmailSettings(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Only the flags that are sent change.
    const flag = (value: unknown) => (typeof value === "boolean" ? value : null);
    await db.query(
      `UPDATE notification_settings
          SET timesheet_approval_emails = COALESCE($3::boolean, timesheet_approval_emails),
              timesheet_reminder_emails = COALESCE($4::boolean, timesheet_reminder_emails)
        WHERE user_id = $1
          AND team_id IN (SELECT id FROM teams WHERE organization_id = $2)`,
      [
        req.user?.id,
        req.user?.organization_id,
        flag(req.body.timesheet_approval_emails),
        flag(req.body.timesheet_reminder_emails),
      ]
    );
    const settings = await readTimesheetEmailSettings(req.user?.id, req.user?.organization_id);
    return res.status(200).send(new ServerResponse(true, settings));
  }

  @HandleExceptions()
  public static async getUnreadCount(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // An MCP connection is limited to one workspace, so it counts only that workspace's
    // notifications. Invitations belong to other workspaces and are left out.
    if (req.mcpAuth) {
      const scoped = await db.query(
        `SELECT COUNT(*)::INTEGER AS notifications_count
         FROM user_notifications
         WHERE user_id = $1 AND read = false AND team_id = $2;`,
        [req.user?.id, req.mcpAuth.teamId]
      );
      return res.status(200).send(new ServerResponse(true, scoped.rows[0]?.notifications_count ?? 0));
    }

    const q = `
      SELECT COALESCE(COUNT(*)::INTEGER, 0) AS notifications_count,
            (SELECT COALESCE(COUNT(*)::INTEGER, 0) FROM email_invitations WHERE LOWER(email) = LOWER((SELECT email FROM users WHERE id = $1))) AS invitations_count
      FROM user_notifications
      WHERE user_id = $1
      AND read = false
    `;

    const result = await db.query(q, [req.user?.id]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data.notifications_count + data.invitations_count));
  }

  @HandleExceptions()
  public static async updateSettings(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      UPDATE notification_settings
      SET email_notifications_enabled = $3,
          popup_notifications_enabled = $4,
          show_unread_items_count     = $5,
          daily_digest_enabled        = $6
      WHERE user_id = $1
        AND team_id = $2
      RETURNING email_notifications_enabled,
        popup_notifications_enabled,
        show_unread_items_count,
        daily_digest_enabled;
    `;

    const result = await db.query(q, [
      req.user?.id,
      req.user?.team_id,
      !!req.body.email_notifications_enabled,
      !!req.body.popup_notifications_enabled,
      !!req.body.show_unread_items_count,
      !!req.body.daily_digest_enabled
    ]);
    const [data] = result.rows;

    const settings = {
      email_notifications_enabled: !!data?.email_notifications_enabled,
      popup_notifications_enabled: !!data?.popup_notifications_enabled,
      show_unread_items_count: !!data?.show_unread_items_count,
      daily_digest_enabled: !!data?.daily_digest_enabled
    };

    return res.status(200).send(new ServerResponse(true, settings));
  }

  @HandleExceptions()
  public static async update(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      UPDATE user_notifications
      SET read = TRUE
      WHERE id = $1
        AND user_id = $2;
    `;
    const result = await db.query(q, [req.params.id, req.user?.id]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async delete(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
        DELETE
        FROM user_notifications
        WHERE id = $1
          AND user_id = $2
    `;
    const result = await db.query(q, [req.params.id, req.user?.id]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async readAll(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
        UPDATE user_notifications
        SET read = TRUE
        WHERE user_id = $1
          AND read IS FALSE;
    `;
    const result = await db.query(q, [req.user?.id]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }
}
