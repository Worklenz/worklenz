import db from "../config/db";
import { IPassportSession } from "../interfaces/passport-session";
import {
  canUserAccessTaskDetail,
  canUserEditTask,
  TASK_ASSIGNEE_READONLY_CODE,
  TASK_ASSIGNEE_RESTRICTED_CODE,
} from "../shared/assignee-task-scope";
import { PROJECT_ROLE_PERMISSIONS } from "../shared/organization-permissions";
import { checkProjectRolePermission } from "../shared/project-role-permissions";
import { getBackdateViolation } from "../shared/timelog-backdate-restriction";
import { getProjectStartDateViolation } from "../shared/timelog-project-date-restriction";
import {
  resolveTaskProjectTeamContext,
  sessionForTaskProjectTeam,
} from "../middlewares/verify-task-access";

/**
 * Request-level checks for time-log writes that do not belong to an Express request, so the timesheet
 * grid can run them once per cell. Nothing here reads or writes `users.active_team`: the team comes from
 * the task, and the user's role is evaluated in that team.
 */

export interface TaskTeam {
  taskId: string;
  projectId: string;
  teamId: string;
}

/** The project and team a task belongs to, or null when the task does not exist. */
export async function resolveTaskTeam(taskId: string): Promise<TaskTeam | null> {
  const lookup = await db.query(
    `SELECT t.project_id, p.team_id AS project_team_id
       FROM tasks t
       INNER JOIN projects p ON t.project_id = p.id
      WHERE t.id = $1
      LIMIT 1;`,
    [taskId]
  );
  if (!lookup.rowCount) return null;
  return { taskId, projectId: lookup.rows[0].project_id, teamId: lookup.rows[0].project_team_id };
}

export type TimeLogAccessResult =
  | { allowed: true; teamId: string; projectId: string; user: IPassportSession }
  | { allowed: false; status: 403; code?: string; message: string };

const DENIED_MESSAGE = "You do not have permission to access this task";

/**
 * Same allow/deny as `verifyTaskAccess` on a write: the task exists, the user may view its project, is an
 * active member of the task's team with access to the project, may see the task under the assignee-scope
 * rules and may edit it. Unlike the middleware it never switches the active team. On allow it returns the
 * session as it would look in the task's team.
 */
export async function checkTimeLogAccess(
  user: IPassportSession | undefined,
  taskId: string
): Promise<TimeLogAccessResult> {
  const deny = (code?: string, message = DENIED_MESSAGE): TimeLogAccessResult => ({
    allowed: false,
    status: 403,
    code,
    message,
  });

  if (!user?.id || !taskId) return deny();

  const task = await resolveTaskTeam(taskId);
  if (!task) return deny("TASK_NOT_FOUND");

  const view = await checkProjectRolePermission(user.id, task.projectId, PROJECT_ROLE_PERMISSIONS.VIEW_PROJECT);
  if (!view.allowed) return deny();

  let accessUser: IPassportSession = user;
  if (task.teamId !== user.team_id) {
    const context = await resolveTaskProjectTeamContext(user.id, task.projectId, task.teamId);
    if (!context) return deny();
    accessUser = sessionForTaskProjectTeam(user, context);
  }

  const mayAccess = await canUserAccessTaskDetail(user.id, taskId, accessUser, {
    requireNotificationLink: false,
    notificationLinkFrom: null,
  });
  if (!mayAccess) return deny(TASK_ASSIGNEE_RESTRICTED_CODE);

  const mayEdit = await canUserEditTask(user.id, taskId, accessUser);
  if (!mayEdit) return deny(TASK_ASSIGNEE_READONLY_CODE);

  return { allowed: true, teamId: task.teamId, projectId: task.projectId, user: accessUser };
}

export interface TimeLogDatesInput {
  taskId: string;
  /** The log being edited, so an edit that keeps its date is not refused as a backdate. */
  workLogId: string | null;
  formattedStart: string;
  userId: string | undefined;
  teamId: string | undefined;
}

/**
 * The project-start-date and backdate rules, as the validators apply them (project first). Returns the
 * message to refuse with (a 400), or null when the date is allowed.
 */
export async function checkTimeLogDates(input: TimeLogDatesInput): Promise<string | null> {
  const projectViolation = await getProjectStartDateViolation({
    taskId: input.taskId,
    workLogId: input.workLogId,
    formattedStart: input.formattedStart,
    userId: input.userId,
  });
  if (projectViolation) return projectViolation;

  const violation = await getBackdateViolation(
    input.formattedStart,
    input.userId,
    input.teamId,
    input.workLogId
  );
  return violation || null;
}
