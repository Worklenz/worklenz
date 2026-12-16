import db from "../../config/db";
import { NotificationsService } from "../notifications/notifications.service";
import { log_error, sanitizePlainText } from "../../shared/utils";

export const TIME_OFF_NOTIFICATION_TYPES = {
  REQUESTED: "TIME_OFF_REQUESTED",
} as const;

/** Where an approver lands when they open a time-off notification. */
export const TIME_OFF_PENDING_URL = "/worklenz/home/my-team?tab=time-off&status=pending";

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
