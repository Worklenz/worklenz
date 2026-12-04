import db from "../config/db";
import { IPassportSession } from "../interfaces/passport-session";
import {
  AUDIT_EVENT_TYPE,
  AuditEventTypeId,
} from "../shared/audit-log-constants";
import { formatLogText, log_error } from "../shared/utils";
import {
  IActivityLog,
  IActivityLogAttributeTypes,
  IActivityLogChangeType,
} from "./activity-logs/interfaces";
import {
  actorFromSessionUser,
  logAuditEvent,
} from "./audit-log.service";

/**
 * Bridges task lifecycle / drawer activity and project file uploads into the
 * workspace-wide Audit Log (Admin Center > Security > Audit Log), under the
 * `tasks` category. Fire-and-forget — never blocks the caller.
 */

interface LogTaskAuditParams {
  organizationId?: string | null;
  teamId?: string | null;
  actorUserId?: string | null;
  actorName?: string | null;
  eventType: AuditEventTypeId;
  description: string;
  oldValue?: string | null;
  newValue?: string | null;
}

const ATTRIBUTE_LABELS: Record<string, string> = {
  [IActivityLogAttributeTypes.NAME]: "name",
  [IActivityLogAttributeTypes.STATUS]: "status",
  [IActivityLogAttributeTypes.PRIORITY]: "priority",
  [IActivityLogAttributeTypes.ASSIGNEES]: "assignee",
  [IActivityLogAttributeTypes.START_DATE]: "start date",
  [IActivityLogAttributeTypes.END_DATE]: "end date",
  [IActivityLogAttributeTypes.ESTIMATION]: "time estimate",
  [IActivityLogAttributeTypes.LABEL]: "label",
  [IActivityLogAttributeTypes.DESCRIPTION]: "description",
  [IActivityLogAttributeTypes.ATTACHMENT]: "attachment",
  [IActivityLogAttributeTypes.COMMENT]: "comment",
  [IActivityLogAttributeTypes.TIME_LOG]: "time log",
  [IActivityLogAttributeTypes.PHASE]: "phase",
  [IActivityLogAttributeTypes.PROGRESS]: "progress",
  [IActivityLogAttributeTypes.WEIGHT]: "weight",
  [IActivityLogAttributeTypes.ARCHIVE]: "archive state",
  [IActivityLogAttributeTypes.PROJECT]: "project",
};

export function logTaskCreatedFromSession(
  user: IPassportSession | undefined | null,
  taskName: string
): void {
  if (!user?.organization_id) return;
  logAuditEvent({
    organizationId: user.organization_id,
    teamId: user.team_id || null,
    actor: actorFromSessionUser(user),
    eventType: AUDIT_EVENT_TYPE.TASK_CREATED.id,
    description: `Created task "${truncate(taskName)}"`,
    newValue: taskName || null,
  });
}

export function logTaskDeletedFromSession(
  user: IPassportSession | undefined | null,
  taskName: string
): void {
  if (!user?.organization_id) return;
  logAuditEvent({
    organizationId: user.organization_id,
    teamId: user.team_id || null,
    actor: actorFromSessionUser(user),
    eventType: AUDIT_EVENT_TYPE.TASK_DELETED.id,
    description: `Deleted task "${truncate(taskName)}"`,
    oldValue: taskName || null,
  });
}

export function logProjectFileUploadedFromSession(
  user: IPassportSession | undefined | null,
  fileName: string,
  _projectId?: string | null
): void {
  if (!user?.organization_id) return;
  logAuditEvent({
    organizationId: user.organization_id,
    teamId: user.team_id || null,
    actor: actorFromSessionUser(user),
    eventType: AUDIT_EVENT_TYPE.PROJECT_FILE_UPLOADED.id,
    description: `Uploaded file "${truncate(fileName)}"`,
    newValue: fileName || null,
  });
}

/** Mirror a per-task activity-log row into the workspace audit log. */
export function mirrorTaskActivityToAuditLog(activityLog: IActivityLog): void {
  queueMicrotask(() => {
    void writeMirroredActivity(activityLog).catch(() => {
      // writeMirroredActivity logs internally; never surface to caller.
    });
  });
}

async function writeMirroredActivity(activityLog: IActivityLog): Promise<void> {
  try {
    const isTaskDeletion =
      activityLog.log_type === IActivityLogChangeType.DELETE &&
      activityLog.attribute_type === IActivityLogAttributeTypes.NAME &&
      !activityLog.task_id;

    // Controllers already emit TASK_DELETED with a session actor; skip to avoid duplicates.
    if (isTaskDeletion) return;

    const teamId =
      activityLog.team_id ||
      (await resolveTeamIdFromTaskOrProject(activityLog.task_id, activityLog.project_id));

    if (!teamId && !activityLog.user_id) return;

    const organizationId = await resolveOrganizationIdForTeamId(teamId);
    if (!organizationId) return;

    const actorName =
      (await resolveActorName(activityLog.user_id)) || "Unknown user";

    const { oldValue, newValue } = await resolveActivityDisplayValues(activityLog);
    const description = buildActivityDescription(activityLog, newValue, oldValue);
    logTaskAuditEvent({
      organizationId,
      teamId,
      actorUserId: activityLog.user_id ?? null,
      actorName,
      eventType: AUDIT_EVENT_TYPE.TASK_UPDATED.id,
      description,
      oldValue,
      newValue,
    });
  } catch (error) {
    log_error(error, { scope: "mirrorTaskActivityToAuditLog" });
  }
}

function logTaskAuditEvent(params: LogTaskAuditParams): void {
  if (!params.organizationId || !params.actorName) return;
  logAuditEvent({
    organizationId: params.organizationId,
    teamId: params.teamId ?? null,
    actor: {
      userId: params.actorUserId ?? null,
      name: params.actorName,
    },
    eventType: params.eventType,
    description: params.description,
    oldValue: params.oldValue,
    newValue: params.newValue,
  });
}

function buildActivityDescription(
  activityLog: IActivityLog,
  resolvedNewValue?: string | null,
  resolvedOldValue?: string | null
): string {
  const attributeKey = activityLog.attribute_type || "field";
  const attributeLabel = ATTRIBUTE_LABELS[attributeKey] || attributeKey.replace(/_/g, " ");
  const verb = formatLogText({
    log_type: (activityLog.log_type as IActivityLogChangeType) || IActivityLogChangeType.UPDATE,
  }).trim();

  const detail =
    activityLog.next_string ||
    resolvedNewValue ||
    activityLog.new_value ||
    resolvedOldValue ||
    activityLog.old_value ||
    null;

  if (detail) {
    return `${capitalize(verb)} ${attributeLabel}: ${truncate(String(detail))}`;
  }
  return `${capitalize(verb)} ${attributeLabel}`;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Attributes whose activity-log values are entity IDs that should be shown as names. */
const ID_ATTRIBUTE_TABLE: Partial<Record<string, string>> = {
  [IActivityLogAttributeTypes.PHASE]: "project_phases",
  [IActivityLogAttributeTypes.STATUS]: "task_statuses",
  [IActivityLogAttributeTypes.PRIORITY]: "task_priorities",
  [IActivityLogAttributeTypes.LABEL]: "team_labels",
};

async function resolveActivityDisplayValues(
  activityLog: IActivityLog
): Promise<{ oldValue: string | null; newValue: string | null }> {
  const attributeType = activityLog.attribute_type || "";
  const table = ID_ATTRIBUTE_TABLE[attributeType];

  // Assignees already store the display name in next_string.
  if (attributeType === IActivityLogAttributeTypes.ASSIGNEES) {
    return {
      oldValue: activityLog.old_value ?? null,
      newValue: activityLog.next_string || activityLog.new_value || null,
    };
  }

  if (!table) {
    return {
      oldValue: activityLog.old_value ?? null,
      newValue: activityLog.new_value ?? activityLog.next_string ?? null,
    };
  }

  const [oldValue, newValue] = await Promise.all([
    resolveEntityName(table, activityLog.old_value),
    resolveEntityName(table, activityLog.new_value),
  ]);

  return { oldValue, newValue };
}

async function resolveEntityName(
  table: string,
  value?: string | null
): Promise<string | null> {
  if (value == null || value === "" || value === "Unmapped") return value ?? null;
  if (!UUID_PATTERN.test(value)) return value;

  try {
    // Table names come only from the static ID_ATTRIBUTE_TABLE map above.
    const result = await db.query(
      `SELECT name FROM ${table} WHERE id = $1::UUID LIMIT 1`,
      [value]
    );
    return result.rows[0]?.name?.trim() || value;
  } catch (error) {
    log_error(error, { scope: "resolveEntityName", table });
    return value;
  }
}

function capitalize(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function truncate(value: string, max = 120): string {
  const trimmed = (value || "").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

async function resolveOrganizationIdForTeamId(teamId: string | null | undefined): Promise<string | null> {
  if (!teamId) return null;
  try {
    // Prefer teams.organization_id (current model). Fall back to the legacy
    // organizations.user_id = teams.user_id join used by older audit helpers.
    const result = await db.query(
      `SELECT COALESCE(
          t.organization_id,
          (SELECT o.id FROM organizations o WHERE o.user_id = t.user_id LIMIT 1)
        ) AS organization_id
       FROM teams t
       WHERE t.id = $1
       LIMIT 1`,
      [teamId]
    );
    return result.rows[0]?.organization_id ?? null;
  } catch (error) {
    log_error(error, { scope: "resolveOrganizationIdForTeamId", teamId });
    return null;
  }
}

async function resolveTeamIdFromTaskOrProject(
  taskId?: string | null,
  projectId?: string | null
): Promise<string | null> {
  try {
    if (taskId) {
      const result = await db.query(
        `SELECT p.team_id
         FROM tasks t
         INNER JOIN projects p ON p.id = t.project_id
         WHERE t.id = $1
         LIMIT 1`,
        [taskId]
      );
      if (result.rows[0]?.team_id) return result.rows[0].team_id;
    }
    if (projectId) {
      const result = await db.query(
        `SELECT team_id FROM projects WHERE id = $1 LIMIT 1`,
        [projectId]
      );
      return result.rows[0]?.team_id ?? null;
    }
  } catch (error) {
    log_error(error, { scope: "resolveTeamIdFromTaskOrProject" });
  }
  return null;
}

async function resolveActorName(userId?: string | null): Promise<string | null> {
  if (!userId) return null;
  try {
    const result = await db.query(
      `SELECT name, email FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return row.name?.trim() || row.email || null;
  } catch (error) {
    log_error(error, { scope: "resolveActorName", userId });
    return null;
  }
}

/** Used by socket quick-create when only a user id / team id is available. */
export async function logTaskCreatedForUser(
  userId: string | null,
  teamId: string | null | undefined,
  taskName: string
): Promise<void> {
  try {
    if (!userId) return;
    const organizationId = await resolveOrganizationIdForTeamId(teamId);
    if (!organizationId) return;
    const actorName = (await resolveActorName(userId)) || "Unknown user";
    logTaskAuditEvent({
      organizationId,
      teamId: teamId ?? null,
      actorUserId: userId,
      actorName,
      eventType: AUDIT_EVENT_TYPE.TASK_CREATED.id,
      description: `Created task "${truncate(taskName)}"`,
      newValue: taskName || null,
    });
  } catch (error) {
    log_error(error, { scope: "logTaskCreatedForUser" });
  }
}
