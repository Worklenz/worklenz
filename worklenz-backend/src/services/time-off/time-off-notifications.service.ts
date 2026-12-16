import db from "../../config/db";
import { NotificationsService } from "../notifications/notifications.service";
import { log_error, sanitizePlainText } from "../../shared/utils";

export const TIME_OFF_NOTIFICATION_TYPES = {
  REQUESTED: "TIME_OFF_REQUESTED",
  APPROVED: "TIME_OFF_APPROVED",
  REJECTED: "TIME_OFF_REJECTED",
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

  return Array.from(new Set(result.rows.map((row: { user_id: string }) => row.user_id).filter(Boolean)));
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
