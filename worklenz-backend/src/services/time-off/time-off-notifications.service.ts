import db from "../../config/db";
import { IO } from "../../shared/io";
import { SocketEvents } from "../../socket.io/events";
import { NotificationsService } from "../notifications/notifications.service";
import { log_error, sanitizePlainText } from "../../shared/utils";

export const TIME_OFF_NOTIFICATION_TYPES = {
  REQUESTED: "TIME_OFF_REQUESTED",
  APPROVED: "TIME_OFF_APPROVED",
  REJECTED: "TIME_OFF_REJECTED",
  CREATED_FOR_YOU: "TIME_OFF_CREATED_FOR_YOU",
  CANCELLED: "TIME_OFF_CANCELLED",
} as const;

/** Where an approver lands when they open a time-off notification. */
export const TIME_OFF_PENDING_URL = "/worklenz/home/my-team?tab=time-off&status=pending";

/** Where the requester lands when they open the decision. */
export const TIME_OFF_TAB_URL = "/worklenz/home/my-team?tab=time-off";

const formatDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

export const formatTimeOffRange = (startDate: string, endDate: string): string =>
  startDate === endDate ? formatDay(startDate) : `${formatDay(startDate)} - ${formatDay(endDate)}`;

/**
 * Owners and Admins of the organization: the only people who approve time off.
 * Team Leads are excluded, matching is_admin() (role name 'Admin' with admin_role).
 */
export async function getOrganizationApproverUserIds(organizationId: string): Promise<string[]> {
  const result = await db.query(
    `
    SELECT tm.user_id
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id
    JOIN roles r ON r.id = tm.role_id
    WHERE t.organization_id = $1
      AND tm.active = TRUE
      AND tm.user_id IS NOT NULL
      AND (r.owner = TRUE OR (r.admin_role = TRUE AND r.name = 'Admin'))
    UNION
    SELECT o.user_id FROM organizations o WHERE o.id = $1
    `,
    [organizationId]
  );

  return Array.from(new Set((result?.rows ?? []).map((row: { user_id: string }) => row.user_id).filter(Boolean)));
}

/**
 * Active non-guest members of the organization who can view the shared Planner.
 * Used to send a payload-free invalidation without exposing private leave details.
 */
async function getOrganizationPlannerViewerUserIds(organizationId: string): Promise<string[]> {
  const result = await db.query(
    `
    SELECT DISTINCT tm.user_id
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id
    WHERE t.organization_id = $1
      AND tm.active = TRUE
      AND tm.user_id IS NOT NULL
      AND COALESCE(tm.is_guest, FALSE) = FALSE
    `,
    [organizationId]
  );

  return Array.from(new Set((result?.rows ?? []).map((row: { user_id: string }) => row.user_id).filter(Boolean)));
}

interface IRequestedNotification {
  organizationId: string;
  /** Team of the member who is off. The notification is stored under it. */
  teamId: string;
  requesterUserId: string;
  requesterName: string;
  startDate: string;
  endDate: string;
}

/**
 * Tells every Owner/Admin that a time-off request is waiting. Never throws: a failed
 * notification must not undo or fail the request itself.
 */
export async function notifyApproversOfRequest(params: IRequestedNotification): Promise<void> {
  try {
    const approverIds = (await getOrganizationApproverUserIds(params.organizationId)).filter(
      userId => userId !== params.requesterUserId
    );
    if (!approverIds.length) return;

    const name = sanitizePlainText(params.requesterName || "A team member");
    const message = `<b>${name}</b> requested time off: ${formatTimeOffRange(params.startDate, params.endDate)}`;

    await Promise.all(
      approverIds.map(userId =>
        NotificationsService.createNotification({
          userId,
          teamId: params.teamId,
          message,
          messageKey: "timeOffRequested",
          messageParams: { name, range: formatTimeOffRange(params.startDate, params.endDate) },
          notificationTypeKey: TIME_OFF_NOTIFICATION_TYPES.REQUESTED,
          taskId: null,
          projectId: null,
          url: TIME_OFF_PENDING_URL,
        })
      )
    );
  } catch (error) {
    log_error(error);
  }
}

interface IDecisionNotification {
  /** users.id of the person who asked for the time off. */
  requesterUserId: string | null;
  deciderUserId: string;
  teamId: string;
  decision: "approved" | "rejected";
  startDate: string;
  endDate: string;
  note?: string | null;
}

/**
 * Tells the requester how their request was decided, with the approver's note. Never throws.
 * Nothing is sent when the approver decided their own request (the Owner/Admin's auto-approval).
 */
export async function notifyRequesterOfDecision(params: IDecisionNotification): Promise<void> {
  try {
    if (!params.requesterUserId || params.requesterUserId === params.deciderUserId) return;

    const range = formatTimeOffRange(params.startDate, params.endDate);
    const verb = params.decision === "approved" ? "approved" : "rejected";
    const note = params.note ? ` Note: ${sanitizePlainText(params.note)}` : "";

    await NotificationsService.createNotification({
      userId: params.requesterUserId,
      teamId: params.teamId,
      message: `Your time off (${range}) was ${verb}.${note}`,
      messageKey: params.decision === "approved" ? "timeOffApproved" : "timeOffRejected",
      messageParams: { range, note },
      notificationTypeKey:
        params.decision === "approved" ? TIME_OFF_NOTIFICATION_TYPES.APPROVED : TIME_OFF_NOTIFICATION_TYPES.REJECTED,
      taskId: null,
      projectId: null,
      url: TIME_OFF_TAB_URL,
    });
  } catch (error) {
    log_error(error);
  }
}

interface IBehalfNotification {
  /** users.id of the member the time off belongs to. */
  memberUserId: string | null;
  actorUserId: string;
  actorName: string;
  teamId: string;
  kind: "created" | "cancelled";
  startDate: string;
  endDate: string;
}

/**
 * Tells a member that an Owner/Admin added or cancelled time off for them. Nothing is sent when
 * the actor is the member. Never throws.
 */
export async function notifyMemberOnTheirBehalf(params: IBehalfNotification): Promise<void> {
  try {
    if (!params.memberUserId || params.memberUserId === params.actorUserId) return;

    const name = sanitizePlainText(params.actorName || "An administrator");
    const range = formatTimeOffRange(params.startDate, params.endDate);
    const created = params.kind === "created";

    await NotificationsService.createNotification({
      userId: params.memberUserId,
      teamId: params.teamId,
      message: created ? `<b>${name}</b> added time off for you: ${range}` : `<b>${name}</b> cancelled your time off: ${range}`,
      messageKey: created ? "timeOffCreatedForYou" : "timeOffCancelled",
      messageParams: { name, range },
      notificationTypeKey: created ? TIME_OFF_NOTIFICATION_TYPES.CREATED_FOR_YOU : TIME_OFF_NOTIFICATION_TYPES.CANCELLED,
      taskId: null,
      projectId: null,
      url: TIME_OFF_TAB_URL,
    });
  } catch (error) {
    log_error(error);
  }
}

export interface ITimeOffSnapshot {
  id: string;
  team_member_id: string;
  organization_id: string;
  start_date: string;
  end_date: string;
  status: string;
  requested_by: string | null;
  member_user_id: string | null;
}

/** The leave as it is now. Taken before a delete, so the people who saw it can still be told. */
export async function snapshotTimeOff(timeOffId: string): Promise<ITimeOffSnapshot | null> {
  const result = await db.query(
    `SELECT mto.id, mto.team_member_id, mto.organization_id, mto.start_date::TEXT AS start_date,
            mto.end_date::TEXT AS end_date, mto.status, mto.requested_by, tm.user_id AS member_user_id
     FROM member_time_off mto
     JOIN team_members tm ON tm.id = mto.team_member_id
     WHERE mto.id = $1`,
    [timeOffId]
  );
  return result.rows[0] ?? null;
}

export interface ITimeOffChange {
  /** "requested": a new pending request. "decided": anything that changes state, dates or tasks. */
  kind: "requested" | "decided";
  timeOffId: string;
  /** For a leave that no longer exists (deleted). */
  snapshot?: ITimeOffSnapshot | null;
}

/**
 * Tells the people who can see this leave that it changed: the member it belongs to, whoever asked
 * for it, and every Owner/Admin. They get a small payload and refetch what they show. Sent after
 * the change is committed. Never throws.
 */
export async function publishTimeOffChange(change: ITimeOffChange): Promise<void> {
  try {
    const row = change.snapshot ?? (await snapshotTimeOff(change.timeOffId));
    if (!row) return;

    const approverIds = await getOrganizationApproverUserIds(row.organization_id);
    const recipients = new Set<string>([...approverIds, row.member_user_id, row.requested_by].filter((id): id is string => !!id));
    const event = change.kind === "requested" ? SocketEvents.TIME_OFF_REQUESTED : SocketEvents.TIME_OFF_DECIDED;
    const payload = {
      time_off_id: row.id,
      team_member_id: row.team_member_id,
      start_date: row.start_date,
      end_date: row.end_date,
      status: row.status,
    };
    for (const userId of recipients) IO.emitToRoom(`user:${userId}`, event, payload);

    // Other Planner viewers do not receive private leave details, only a payload-free
    // invalidation so open Planner capacity/workload views stay fresh.
    if (change.kind === "decided") {
      const viewerIds = await getOrganizationPlannerViewerUserIds(row.organization_id);
      for (const userId of viewerIds) {
        if (!recipients.has(userId)) {
          IO.emitToRoom(`user:${userId}`, SocketEvents.PLANNER_CAPACITY_UPDATED);
        }
      }
    }
  } catch (error) {
    log_error(error);
  }
}

/** Looks the member up from the leave, then tells them (see notifyMemberOnTheirBehalf). Never throws. */
export async function notifyMemberOnTheirBehalfForLeave(
  leaveId: string,
  actor: { userId: string; name: string },
  kind: "created" | "cancelled"
): Promise<void> {
  try {
    const result = await db.query(
      `SELECT tm.user_id AS member_user_id, tm.team_id, mto.start_date::TEXT AS start_date, mto.end_date::TEXT AS end_date
       FROM member_time_off mto
       JOIN team_members tm ON tm.id = mto.team_member_id
       WHERE mto.id = $1`,
      [leaveId]
    );
    const row = result.rows[0];
    if (!row) return;
    await notifyMemberOnTheirBehalf({
      memberUserId: row.member_user_id,
      actorUserId: actor.userId,
      actorName: actor.name,
      teamId: row.team_id,
      kind,
      startDate: row.start_date,
      endDate: row.end_date,
    });
  } catch (error) {
    log_error(error);
  }
}
