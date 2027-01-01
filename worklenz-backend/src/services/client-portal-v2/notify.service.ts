import db from "../../config/db";
import { getClientPortalBaseUrl } from "../../cron_jobs/helpers";
import { sendEmail } from "../../shared/email";
import { IO } from "../../shared/io";
import { htmlToPlainText, log_error, sanitizePlainText } from "../../shared/utils";
import {
  CLIENT_PORTAL_SOCKET,
  ClientPortalDataUpdatedPayload,
  clientPortalClientRoomName,
  clientPortalContactRoomName,
  clientPortalTeamRoomName,
} from "../../socket.io/client-portal-room";
import { NotificationsService } from "../notifications/notifications.service";
import {
  ClientNotificationEvent,
  TeamNotificationEvent,
  getPortalSettingsV2,
} from "./settings.service";
import {
  OWNER_OR_ADMIN_ROLE_SQL,
  discussionLinkForStaff,
  getDiscussionStaffRecipients,
} from "./discussion-access";
import { ClientSection, getClientSections } from "./client-sections";
import { contactSeesBillingSql } from "../../shared/client-portal-permissions";
import { CONTACT_CAN_OPEN_PROJECT_SQL } from "./scope";
import { Queryable } from "./types";
import { CLIENT_PORTAL_ACCESS_ACTIVE_SQL } from "./subject";

/**
 * Notifications for Client Portal v2.
 *
 * Staff side: one notification per meaningful event, fanned out to every workspace Owner and Admin
 * and to the client's account owner, each with their own read state, written to
 * user_notifications with a deep link to the exact item and pushed over the existing socket.
 * In-app is always on; email is per event in Portal Settings > Notifications.
 *
 * Client side: a client_portal_notifications row (in-app, always on) and, per event, an email to
 * the active client users on the project. Client notifications never contain internal-only text:
 * callers pass only client-visible titles and bodies.
 *
 * Both paths also emit `client_portal:data_updated` so open Admin / Client Portal UIs can invalidate
 * their caches. Active contact rooms receive an identifier-free event. projectId and referenceId
 * go only to the contact rooms of people allowed to see that item.
 */

export type StaffNotificationKind =
  | "Comment"
  | "Approval"
  | "Change Request"
  | "File"
  | "Access"
  | "Project"
  | "Invoice";

const STAFF_KIND_TO_TYPE: Record<StaffNotificationKind, string> = {
  Comment: "discussion",
  Approval: "approval",
  "Change Request": "change_request",
  File: "file",
  Access: "access",
  Project: "project_update",
  Invoice: "invoice",
};

export interface PortalDataUpdatedOptions {
  staffSocketIds?: Array<string | null | undefined>;
  /**
   * Contacts who may receive projectId and referenceId. When set (including an empty list), those
   * identifiers are delivered only to this set, still limited to contacts who can open the project.
   * When omitted, a change request goes to its viewers (requester and client admins); any other
   * event with a project goes to contacts who can open that project. Other contacts never receive the identifiers.
   */
  onlyContactIds?: string[];
}

/** Even "an invoice changed" is billing information. */
const isBillingUpdate = (payload: ClientPortalDataUpdatedPayload): boolean => payload.type === "invoice";

/** Active contacts hear that something changed without learning which project or item. */
const identifierFreePayload = (payload: ClientPortalDataUpdatedPayload): ClientPortalDataUpdatedPayload => ({
  teamId: payload.teamId,
  clientId: payload.clientId ?? null,
  type: payload.type,
  source: payload.source,
  projectId: null,
  referenceId: null,
});

const ACTIVE_CONTACT_SQL = `
  cc.client_id = $1
  AND cc.team_id = $2
  AND cc.disabled_at IS NULL
  AND cc.activated_at IS NOT NULL
  AND cu.status = 'active'
  AND cu.deleted_at IS NULL
  AND c.deleted_at IS NULL
  AND c.status <> 'inactive'
  AND ${CLIENT_PORTAL_ACCESS_ACTIVE_SQL}
  AND EXISTS (
    SELECT 1 FROM client_user_organizations cuo
     WHERE cuo.client_user_id = cu.id AND cuo.team_id = cc.team_id
  )
  AND ($3::uuid IS NULL OR ${CONTACT_CAN_OPEN_PROJECT_SQL("cc.id", "$3")})
`;

/**
 * Active contacts allowed to learn a portal item's identifiers. `onlyContactIds` null means every
 * contact who passes the project check; an array (including empty) restricts to that set.
 */
async function listIdentifierAudience(input: {
  clientId: string;
  teamId: string;
  projectId: string | null;
  onlyContactIds: string[] | null;
  changeRequestId?: string | null;
  /** Only people who may see billing. */
  billingOnly?: boolean;
}): Promise<string[]> {
  const changeRequestOnly = Boolean(input.changeRequestId);
  const result = await db.query(
    `SELECT DISTINCT cc.id
       FROM client_contacts cc
       JOIN client_users cu ON cu.id = cc.client_user_id
       JOIN clients c ON c.id = cc.client_id
      WHERE ${ACTIVE_CONTACT_SQL}
        AND ($4::uuid[] IS NULL OR cc.id = ANY($4::uuid[]))
        AND (
          $5::uuid IS NULL
          OR cc.role = 'admin'
          OR cc.id = (
            SELECT r.requester_contact_id
              FROM client_portal_change_requests r
             WHERE r.id = $5
               AND r.client_id = $1
               AND r.organization_team_id = $2
             LIMIT 1
          )
        )
        AND ($6::boolean IS NOT TRUE OR ${contactSeesBillingSql("cc")})`,
    [
      input.clientId,
      input.teamId,
      input.projectId,
      input.onlyContactIds,
      changeRequestOnly ? input.changeRequestId : null,
      input.billingOnly === true,
    ]
  );
  return result.rows.map(row => row.id as string).filter((id): id is string => Boolean(id));
}

async function deliverIdentifiersToContacts(
  payload: ClientPortalDataUpdatedPayload,
  onlyContactIds: string[] | undefined
): Promise<void> {
  const clientId = payload.clientId;
  if (!clientId) return;

  const explicitAudience = onlyContactIds !== undefined;
  const privateChangeRequest = !explicitAudience && payload.type === "change_request" && Boolean(payload.referenceId);
  if (!explicitAudience && !privateChangeRequest && !payload.projectId) return;

  const contactIds = await listIdentifierAudience({
    clientId,
    teamId: payload.teamId,
    projectId: payload.projectId ?? null,
    onlyContactIds: explicitAudience ? onlyContactIds : null,
    changeRequestId: privateChangeRequest ? payload.referenceId : null,
    billingOnly: isBillingUpdate(payload),
  });

  for (const contactId of contactIds) {
    IO.emitToRoom(
      clientPortalContactRoomName(payload.teamId, clientId, contactId),
      CLIENT_PORTAL_SOCKET.DATA_UPDATED,
      payload
    );
  }
}

/** The socket of the client's active account owner, who is not in the team room (it carries every client's changes). */
async function getAccountOwnerSocketId(teamId: string, clientId: string): Promise<string | null> {
  const result = await db.query(
    `SELECT u.socket_id
       FROM clients c
       JOIN team_members tm ON tm.id = c.account_owner_id AND tm.team_id = c.team_id
        AND tm.active IS TRUE AND COALESCE(tm.is_guest, FALSE) IS FALSE
       JOIN users u ON u.id = tm.user_id
      WHERE c.id = $1::uuid AND c.team_id = $2::uuid AND c.deleted_at IS NULL`,
    [clientId, teamId]
  );
  return result.rows[0]?.socket_id ?? null;
}

/** Fan-out for open Admin / Client Portal UIs (no DB write). Safe to call after commit. */
export async function emitPortalDataUpdated(
  payload: ClientPortalDataUpdatedPayload,
  options?: PortalDataUpdatedOptions
): Promise<void> {
  try {
    IO.emitToRoom(clientPortalTeamRoomName(payload.teamId), CLIENT_PORTAL_SOCKET.DATA_UPDATED, payload);
    // Direct emit to staff sockets (same path as the notification toast). Room join is best-effort;
    // without this, an admin who never joined the portal room sees the bell but not the list refresh.
    // Staff are workspace owners/admins or the client's account owner, so they still receive item identifiers.
    const staffSocketIds = new Set(options?.staffSocketIds ?? []);
    // Invoices are Owner/Admin only.
    if (payload.clientId && !isBillingUpdate(payload)) {
      staffSocketIds.add(
        await getAccountOwnerSocketId(payload.teamId, payload.clientId).catch(error => {
          log_error(error);
          return null;
        })
      );
    }
    for (const socketId of staffSocketIds) {
      if (socketId) {
        IO.emit(CLIENT_PORTAL_SOCKET.DATA_UPDATED, socketId, payload);
      }
    }
    if (payload.clientId) {
      // Recheck access before each delivery; connected sockets may have been revoked since joining.
      const activeContacts = await listIdentifierAudience({
        clientId: payload.clientId,
        teamId: payload.teamId,
        projectId: null,
        onlyContactIds: null,
        billingOnly: isBillingUpdate(payload),
      });
      for (const contactId of activeContacts) {
        IO.emitToRoom(
          clientPortalContactRoomName(payload.teamId, payload.clientId, contactId),
          CLIENT_PORTAL_SOCKET.DATA_UPDATED,
          identifierFreePayload(payload)
        );
      }
      await deliverIdentifiersToContacts(payload, options?.onlyContactIds);
    }
  } catch (error) {
    log_error(error);
  }
}

/**
 * Tells open portals that what clients get has changed: one client's, or every client's for a workspace setting.
 * Carries nothing but that; each portal asks again for what it may see. Call it after commit.
 */
export async function emitPortalSettingsUpdated(teamId: string, clientId: string | null): Promise<void> {
  if (clientId) return emitPortalDataUpdated({ teamId, clientId, type: "settings", source: "staff" });
  try {
    await emitPortalDataUpdated({ teamId, type: "settings", source: "staff" });
    const clients = await db.query(
      `SELECT DISTINCT cc.client_id FROM client_contacts cc
        WHERE cc.team_id = $1 AND cc.activated_at IS NOT NULL AND cc.disabled_at IS NULL`,
      [teamId]
    );
    for (const { client_id } of clients.rows) {
      IO.emitToRoom(
        clientPortalClientRoomName(teamId, client_id),
        CLIENT_PORTAL_SOCKET.DATA_UPDATED,
        identifierFreePayload({ teamId, clientId: client_id, type: "settings", source: "staff" })
      );
    }
  } catch (error) {
    log_error(error);
  }
}

export interface StaffNotificationInput {
  teamId: string;
  kind: StaffNotificationKind;
  title: string;
  body: string;
  /** In-app deep link, e.g. /worklenz/client-portal/approvals/<id>. */
  url: string;
  projectId?: string | null;
  /** When set, also fans out to the client socket room for live portal sync. */
  clientId?: string | null;
  referenceId?: string | null;
  /** When set, the team's email toggle for this event decides whether an email also goes out. */
  emailEvent?: TeamNotificationEvent;
  /** A published project update is created already read so it does not raise the badge. */
  alreadyRead?: boolean;
}

interface StaffRecipient {
  user_id: string;
  name: string;
  email: string;
  socket_id: string | null;
  team_name: string;
}

const NOTIFICATION_TYPE_KEY: Record<StaffNotificationKind, string> = {
  Comment: "CLIENT_PORTAL_COMMENT",
  Approval: "CLIENT_PORTAL_APPROVAL",
  "Change Request": "CLIENT_PORTAL_CHANGE_REQUEST",
  File: "CLIENT_PORTAL_FILE",
  Access: "CLIENT_PORTAL_ACCESS",
  Project: "CLIENT_PORTAL_PROJECT",
  Invoice: "CLIENT_PORTAL_INVOICE",
};

/**
 * The people the client activity bell is for: Owners and Admins of the workspace and, when `clientId` is
 * given, that client's account owner.
 */
export async function getStaffRecipients(
  q: Queryable,
  teamId: string,
  clientId: string | null = null
): Promise<StaffRecipient[]> {
  const result = await q.query(
    `SELECT u.id AS user_id, u.name, u.email, u.socket_id, t.name AS team_name
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       JOIN roles r ON r.id = tm.role_id
       JOIN teams t ON t.id = tm.team_id
      WHERE tm.team_id = $1
        AND tm.active IS TRUE
        AND (
          r.admin_role IS TRUE
          OR r.owner IS TRUE
          OR (
            COALESCE(tm.is_guest, FALSE) IS FALSE
            AND EXISTS (
              SELECT 1
                FROM clients c
               WHERE c.id = $2::uuid
                 AND c.team_id = tm.team_id
                 AND c.deleted_at IS NULL
                 AND c.account_owner_id = tm.id
            )
          )
        )`,
    [teamId, clientId]
  );
  return result.rows as StaffRecipient[];
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const buildEmailHtml = (title: string, body: string, link: string) =>
  `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
     <p style="font-weight:bold;margin:0 0 8px">${escapeHtml(title)}</p>
     <p style="margin:0 0 16px">${escapeHtml(body)}</p>
     <p style="margin:0"><a href="${escapeHtml(link)}">Open in Worklenz</a></p>
   </div>`;

/**
 * Notifies the workspace's Owners and Admins and the client's account owner. Never throws: a notification failure must not undo
 * the action that caused it.
 */
export async function notifyStaff(input: StaffNotificationInput): Promise<void> {
  try {
    // Invoices open in a page that is Owner/Admin only, so an account owner is not sent there.
    const accountOwnerOf = input.kind === "Invoice" ? null : (input.clientId ?? null);
    const recipients = await getStaffRecipients(db, input.teamId, accountOwnerOf);
    if (recipients.length === 0) return;

    // Bodies may be rich-text HTML from portal editors; notifications and emails are plain text.
    const plainBody = htmlToPlainText(input.body);
    const message = sanitizePlainText(`${input.title}: ${plainBody}`.slice(0, 500));
    const typeKey = NOTIFICATION_TYPE_KEY[input.kind];

    for (const recipient of recipients) {
      if (input.alreadyRead) {
        // Created already read, so it appears in the bell without raising the unread badge.
        await db.query(
          `INSERT INTO user_notifications (message, user_id, team_id, project_id, notification_type_key, url, read)
           VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
          [message, recipient.user_id, input.teamId, input.projectId ?? null, typeKey, input.url]
        );
        continue;
      }

      await NotificationsService.createNotification({
        userId: recipient.user_id,
        teamId: input.teamId,
        socketId: recipient.socket_id ?? undefined,
        message,
        notificationTypeKey: typeKey,
        taskId: null,
        projectId: input.projectId ?? null,
        url: input.url,
      });
    }

    // Deliver live updates before optional email work can delay or fail them.
    await emitPortalDataUpdated(
      {
        teamId: input.teamId,
        clientId: input.clientId ?? null,
        projectId: input.projectId ?? null,
        type: STAFF_KIND_TO_TYPE[input.kind],
        referenceId: input.referenceId ?? null,
        source: "client",
      },
      { staffSocketIds: recipients.map(recipient => recipient.socket_id) }
    );

    if (input.emailEvent && !input.alreadyRead) {
      const settings = await getPortalSettingsV2(db, input.teamId);
      if (settings.team_email_events[input.emailEvent]) {
        const appUrl = process.env.FRONTEND_URL || "";
        const link = `${appUrl}${input.url}`;
        const html = buildEmailHtml(input.title, plainBody, link);
        await Promise.all(
          recipients
            .filter(recipient => recipient.email)
            .map(recipient =>
              sendEmail({ to: [recipient.email], subject: input.title, html }).catch(log_error)
            )
        );
      }
    }

  } catch (error) {
    log_error(error);
  }
}

/**
 * Notifies staff about a client message in a discussion thread:
 * Owners, Admins, the client's active account owner, and other staff who wrote in that thread and can
 * still open it.
 * Owners/Admins link to `/worklenz/client-portal/discussions/:threadId`; everyone else links to
 * `/worklenz/home/inbox?thread=:threadId`. Live socket updates go to the exact same staff set.
 * Never throws.
 */
export async function notifyStaffDiscussion(input: {
  teamId: string;
  threadId: string;
  title: string;
  body: string;
  projectId: string | null;
  clientId: string;
  emailEvent?: TeamNotificationEvent;
}): Promise<void> {
  try {
    const recipients = await getDiscussionStaffRecipients(db, input.teamId, input.threadId);
    if (recipients.length === 0) return;

    const plainBody = htmlToPlainText(input.body);
    const message = sanitizePlainText(`${input.title}: ${plainBody}`.slice(0, 500));

    for (const recipient of recipients) {
      await NotificationsService.createNotification({
        userId: recipient.user_id,
        teamId: input.teamId,
        socketId: recipient.socket_id ?? undefined,
        message,
        notificationTypeKey: NOTIFICATION_TYPE_KEY.Comment,
        taskId: null,
        projectId: input.projectId,
        url: discussionLinkForStaff(input.threadId, recipient.is_admin),
      });
    }

    await emitPortalDataUpdated(
      {
        teamId: input.teamId,
        clientId: input.clientId,
        projectId: input.projectId,
        type: STAFF_KIND_TO_TYPE.Comment,
        referenceId: input.threadId,
        source: "client",
      },
      { staffSocketIds: recipients.map(recipient => recipient.socket_id) }
    );

    if (input.emailEvent) {
      const settings = await getPortalSettingsV2(db, input.teamId);
      if (settings.team_email_events[input.emailEvent]) {
        const appUrl = process.env.FRONTEND_URL || "";
        await Promise.all(
          recipients
            .filter(recipient => recipient.email)
            .map(recipient => {
              const link = `${appUrl}${discussionLinkForStaff(input.threadId, recipient.is_admin)}`;
              return sendEmail({
                to: [recipient.email],
                subject: input.title,
                html: buildEmailHtml(input.title, plainBody, link),
              }).catch(log_error);
            })
        );
      }
    }
  } catch (error) {
    log_error(error);
  }
}

/**
 * In-app notification to staff mentioned in an internal discussion comment, deep-linked to the
 * thread (Client Portal for Owners/Admins, Home > Inbox for other staff). Never throws: a
 * notification failure must not undo the comment.
 */
export async function notifyMentionedMembers(input: {
  teamId: string;
  projectId: string | null;
  threadId: string;
  authorName: string;
  /** Project name, or "General" / client name when mentioning in a General conversation. */
  projectName: string;
  text: string;
  userIds: string[];
}): Promise<void> {
  try {
    if (input.userIds.length === 0) return;
    const users = await db.query(
      `SELECT u.id, u.socket_id,
              COALESCE(
                (${OWNER_OR_ADMIN_ROLE_SQL("r")} OR t.user_id = u.id),
                FALSE
              ) AS is_admin
         FROM users u
         LEFT JOIN teams t ON t.id = $2::uuid
         LEFT JOIN team_members tm ON tm.team_id = $2::uuid AND tm.user_id = u.id AND tm.active IS TRUE
         LEFT JOIN roles r ON r.id = tm.role_id
        WHERE u.id = ANY($1::uuid[])`,
      [input.userIds, input.teamId]
    );
    const preview = input.text.length > 140 ? `${input.text.slice(0, 137)}...` : input.text;
    const message = sanitizePlainText(
      `${input.authorName} mentioned you in a discussion on ${input.projectName}: ${preview}`.slice(0, 500)
    );

    for (const user of users.rows) {
      await NotificationsService.createNotification({
        userId: user.id,
        teamId: input.teamId,
        socketId: user.socket_id ?? undefined,
        message,
        notificationTypeKey: "CLIENT_PORTAL_COMMENT",
        taskId: null,
        projectId: input.projectId,
        url: discussionLinkForStaff(input.threadId, user.is_admin === true),
      });
    }
  } catch (error) {
    log_error(error);
  }
}

export interface ClientNotificationInput {
  teamId: string;
  clientId: string;
  projectId?: string | null;
  /** Stored as the notification type (approval, change_request, discussion, milestone, project_update, file, access). */
  type: string;
  /** Client-visible title and body only. */
  title: string;
  message: string;
  referenceId?: string | null;
  referenceNumber?: string | null;
  /** When set, the team's per-event email toggle decides whether active client users are also emailed. */
  emailEvent?: ClientNotificationEvent;
  /** Restricts the email (and the in-app audience) to specific client users, e.g. the named approver. */
  onlyContactIds?: string[];
  /** Path inside the client portal the notification opens. */
  portalPath?: string;
}

/** Notifications about an item of a section a client may not get. */
const SECTION_OF_NOTIFICATION: Record<string, ClientSection | undefined> = { file: "files", milestone: "progress" };

/**
 * Creates the in-app notification for a client organization and emails the active client users on
 * the project when the event is switched on. Never throws.
 */
export async function notifyClientUsers(input: ClientNotificationInput): Promise<void> {
  try {
    const section = SECTION_OF_NOTIFICATION[input.type];
    if (section && !(await getClientSections(db, input.teamId, input.clientId))[section]) {
      // The client does not get this section, so they are not told. Staff screens still refresh.
      const team = await getStaffRecipients(db, input.teamId, input.clientId).catch((error): StaffRecipient[] => {
        log_error(error);
        return [];
      });
      await emitPortalDataUpdated(
        { teamId: input.teamId, clientId: null, projectId: input.projectId ?? null, type: input.type, referenceId: input.referenceId ?? null, source: "staff" },
        { staffSocketIds: team.map(recipient => recipient.socket_id) }
      );
      return;
    }

    const plainMessage = htmlToPlainText(input.message);
    await db.query(
      `INSERT INTO client_portal_notifications
         (client_id, organization_team_id, type, reference_id, reference_number, title, message, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        input.clientId,
        input.teamId,
        input.type,
        input.referenceId ?? null,
        input.referenceNumber ?? null,
        input.title.slice(0, 255),
        plainMessage,
        JSON.stringify({
          project_id: input.projectId ?? null,
          portal_path: input.portalPath ?? null,
          contact_ids: input.onlyContactIds ?? null,
        }),
      ]
    );

    // A failed staff lookup must not suppress the room update or subsequent email work.
    const staff = await getStaffRecipients(db, input.teamId, input.clientId).catch((error): StaffRecipient[] => {
      log_error(error);
      return [];
    });
    await emitPortalDataUpdated(
      {
        teamId: input.teamId,
        clientId: input.clientId,
        projectId: input.projectId ?? null,
        type: input.type,
        referenceId: input.referenceId ?? null,
        source: "staff",
      },
      {
        staffSocketIds: staff.map(recipient => recipient.socket_id),
        onlyContactIds: input.onlyContactIds,
      }
    );

    if (input.emailEvent) {
      const settings = await getPortalSettingsV2(db, input.teamId);
      if (settings.client_email_events[input.emailEvent]) {
        const recipients = await db.query(
          `SELECT DISTINCT cc.email
             FROM client_contacts cc
             JOIN client_users cu ON cu.id = cc.client_user_id AND cu.status = 'active'
            WHERE cc.client_id = $1
              AND cc.team_id = $2
              AND cc.disabled_at IS NULL
              AND cc.activated_at IS NOT NULL
              AND ($3::uuid IS NULL OR ${CONTACT_CAN_OPEN_PROJECT_SQL("cc.id", "$3")})
              AND ($4::uuid[] IS NULL OR cc.id = ANY($4::uuid[]))
              -- Email is disabled by default for clients; a client must explicitly enable it in Settings > Notifications.
              AND EXISTS (
                    SELECT 1 FROM client_contact_notification_prefs np
                     WHERE np.contact_id = cc.id AND np.event_type = $5 AND np.email IS TRUE)`,
          [input.clientId, input.teamId, input.projectId ?? null, input.onlyContactIds ?? null, input.emailEvent]
        );

        const link = `${getClientPortalBaseUrl()}${input.portalPath ?? ""}`;
        const html = buildEmailHtml(input.title, plainMessage, link);
        await Promise.all(
          recipients.rows.map(row =>
            sendEmail({ to: [row.email as string], subject: input.title, html }).catch(log_error)
          )
        );
      }
    }

  } catch (error) {
    log_error(error);
  }
}
