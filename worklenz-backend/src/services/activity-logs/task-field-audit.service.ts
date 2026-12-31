import moment from "moment";
import db from "../../config/db";
import { formatDuration, log_error } from "../../shared/utils";
import { AUDIT_EVENT_TYPE } from "../../shared/audit-log-constants";
import { logAuditEvent, resolveOrganizationIdForUserId } from "../audit-log.service";
import { IActivityLog, IActivityLogAttributeTypes, IActivityLogChangeType } from "./interfaces";

/**
 * Mirrors Task Drawer field edits and time log entries into the workspace Audit Log (ticket
 * 1121), alongside the per-task Activity Log write `insertToActivityLogs` already performs. Only
 * the fields a user can change from the Task Drawer, plus time logs, are mirrored — comments
 * stay per-task only, per the existing scope decision (see activity-logging.service.ts).
 *
 * Fire-and-forget by design, matching `logAuditEvent`: never throws, never blocks the caller.
 */

const TASK_FIELD_LABELS: Partial<Record<string, string>> = {
  [IActivityLogAttributeTypes.NAME]: "Name",
  [IActivityLogAttributeTypes.DESCRIPTION]: "Description",
  [IActivityLogAttributeTypes.STATUS]: "Status",
  [IActivityLogAttributeTypes.PRIORITY]: "Priority",
  [IActivityLogAttributeTypes.ASSIGNEES]: "Assignee",
  [IActivityLogAttributeTypes.LABEL]: "Label",
  [IActivityLogAttributeTypes.START_DATE]: "Start date",
  [IActivityLogAttributeTypes.END_DATE]: "End date",
  [IActivityLogAttributeTypes.ESTIMATION]: "Estimation",
  [IActivityLogAttributeTypes.PHASE]: "Phase",
  [IActivityLogAttributeTypes.PROGRESS]: "Progress",
  [IActivityLogAttributeTypes.WEIGHT]: "Weight",
};

export interface TaskAuditContext {
  taskName: string;
  teamId: string;
  organizationId: string;
  actorName: string;
}

async function resolveTaskAuditContext(taskId: string, userId: string): Promise<TaskAuditContext | null> {
  try {
    const result = await db.query(
      `SELECT t.name AS task_name, p.team_id, u.name AS actor_name
       FROM tasks t
              JOIN projects p ON p.id = t.project_id
              JOIN users u ON u.id = $2
       WHERE t.id = $1`,
      [taskId, userId]
    );
    const row = result.rows[0];
    if (!row) return null;

    // Reuses the same membership-checked org/team lookup the rest of the Audit Log write
    // path uses, pinned to the task's own team rather than the actor's active team.
    const org = await resolveOrganizationIdForUserId(userId, row.team_id);
    if (!org) return null;

    return {
      taskName: row.task_name,
      teamId: org.teamId,
      organizationId: org.organizationId,
      actorName: row.actor_name,
    };
  } catch (error) {
    log_error(error, { scope: "resolveTaskAuditContext", taskId });
    return null;
  }
}

async function resolveName(table: "task_statuses" | "task_priorities" | "project_phases" | "team_labels", id?: string | null): Promise<string | null> {
  if (!id) return null;
  try {
    const result = await db.query(`SELECT name FROM ${table} WHERE id = $1`, [id]);
    return result.rows[0]?.name ?? null;
  } catch (error) {
    log_error(error, { scope: "resolveName", table });
    return null;
  }
}

/** The mirror label for a Task Drawer field edit, or undefined when the write is not mirrored. */
function mirroredFieldLabel(activityLog: IActivityLog): string | undefined {
  if (!activityLog.attribute_type) return undefined;
  if (
    activityLog.attribute_type === IActivityLogAttributeTypes.NAME &&
    activityLog.log_type === IActivityLogChangeType.DELETE
  ) {
    return undefined;
  }
  return TASK_FIELD_LABELS[activityLog.attribute_type];
}

/**
 * Starts the task/team/organization/actor lookup at the time of the activity write, so that a
 * task deleted right afterwards still gets its edit audited. Undefined when nothing is mirrored.
 * Never rejects. Reads through the pool, never a caller's transaction, so it cannot abort it.
 */
export function captureTaskAuditContext(activityLog: IActivityLog): Promise<TaskAuditContext | null> | undefined {
  const { task_id, user_id, attribute_type } = activityLog;
  if (!task_id || !user_id) return undefined;
  if (attribute_type !== IActivityLogAttributeTypes.TIME_LOG && !mirroredFieldLabel(activityLog)) return undefined;
  return resolveTaskAuditContext(task_id, user_id);
}

/** The captured context, or a fresh lookup for a task that was not yet committed when captured. */
async function taskAuditContextFor(
  activityLog: IActivityLog,
  captured?: Promise<TaskAuditContext | null>
): Promise<TaskAuditContext | null> {
  return (await captured) ?? resolveTaskAuditContext(activityLog.task_id as string, activityLog.user_id as string);
}

/**
 * Phrases the description's verb to match what actually happened, instead of a generic
 * "changed" for every field. Label and assignee edits are additions/removals, not a value
 * replacement, so the Audit Log should read "Label added"/"Label removed" accordingly.
 */
function describeFieldAction(attributeType: string, logType: string | undefined, fieldLabel: string): string {
  if (attributeType === IActivityLogAttributeTypes.LABEL) {
    return logType === IActivityLogChangeType.DELETE ? `${fieldLabel} removed` : `${fieldLabel} added`;
  }
  if (attributeType === IActivityLogAttributeTypes.ASSIGNEES) {
    return logType === IActivityLogChangeType.UNASSIGN ? `${fieldLabel} removed` : `${fieldLabel} added`;
  }
  return `${fieldLabel} changed`;
}

/** Resolves old/new into human-readable text; IDs (status, priority, phase, label) are looked up by name. */
async function resolveDisplayValues(activityLog: IActivityLog): Promise<[string | null, string | null]> {
  const { attribute_type, old_value, new_value, next_string, log_type } = activityLog;

  switch (attribute_type) {
    case IActivityLogAttributeTypes.STATUS: {
      const [oldName, newName] = await Promise.all([
        resolveName("task_statuses", old_value),
        resolveName("task_statuses", new_value),
      ]);
      return [oldName, newName];
    }
    case IActivityLogAttributeTypes.PRIORITY: {
      const [oldName, newName] = await Promise.all([
        resolveName("task_priorities", old_value),
        resolveName("task_priorities", new_value),
      ]);
      return [oldName, newName];
    }
    case IActivityLogAttributeTypes.PHASE: {
      const [oldName, newName] = await Promise.all([
        resolveName("project_phases", old_value),
        resolveName("project_phases", new_value),
      ]);
      return [oldName, newName];
    }
    case IActivityLogAttributeTypes.LABEL: {
      const labelName = next_string ?? (await resolveName("team_labels", new_value)) ?? new_value ?? null;
      return log_type === IActivityLogChangeType.DELETE ? [labelName, null] : [null, labelName];
    }
    case IActivityLogAttributeTypes.ASSIGNEES:
      return log_type === IActivityLogChangeType.UNASSIGN
        ? [next_string ?? null, null]
        : [null, next_string ?? null];
    default:
      return [old_value ?? null, new_value ?? null];
  }
}

async function writeTaskFieldAudit(
  activityLog: IActivityLog,
  label: string,
  captured?: Promise<TaskAuditContext | null>
): Promise<void> {
  try {
    const context = await taskAuditContextFor(activityLog, captured);
    if (!context) return;

    const [oldValue, newValue] = await resolveDisplayValues(activityLog);
    const action = describeFieldAction(activityLog.attribute_type as string, activityLog.log_type, label);

    logAuditEvent({
      organizationId: context.organizationId,
      teamId: context.teamId,
      actor: { userId: activityLog.user_id as string, name: context.actorName },
      eventType: AUDIT_EVENT_TYPE.TASK_UPDATED.id,
      description: `Task "${context.taskName}": ${action}`,
      oldValue,
      newValue,
    });
  } catch (error) {
    log_error(error, { scope: "mirrorTaskFieldChangeToAuditLog", taskId: activityLog.task_id });
  }
}

/**
 * Call after a successful `insertToActivityLogs` write. Attribute types outside
 * `TASK_FIELD_LABELS` (comments, archive, attachments, project-level entries) are not mirrored.
 * Time logs are handled separately by `mirrorTimeLogToAuditLog`. Task deletion (attribute_type
 * NAME + log_type DELETE) is excluded too — that is audited directly as `task_deleted` by
 * TasksController.deleteById, with the task's full details captured before the row is gone.
 */
export function mirrorTaskFieldChangeToAuditLog(
  activityLog: IActivityLog,
  captured?: Promise<TaskAuditContext | null>
): void {
  if (!activityLog.task_id || !activityLog.user_id) return;

  const label = mirroredFieldLabel(activityLog);
  if (!label) return;

  queueMicrotask(() => {
    writeTaskFieldAudit(activityLog, label, captured).catch(() => {
      // writeTaskFieldAudit already catches and logs internally; last-resort net.
    });
  });
}

/** Renders a `task_work_log.time_spent` seconds value (stored as a string) as "1h 30m". */
function formatSecondsValue(value: string | null): string | null {
  if (value === null || value === undefined || value === "") return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return null;
  return formatDuration(moment.duration(seconds, "seconds"));
}

async function writeTimeLogAudit(
  activityLog: IActivityLog,
  captured?: Promise<TaskAuditContext | null>
): Promise<void> {
  try {
    const context = await taskAuditContextFor(activityLog, captured);
    if (!context) return;

    const isMove = activityLog.next_string === "moved_to" || activityLog.next_string === "moved_from";

    let eventType: string;
    let description: string;

    switch (activityLog.log_type) {
      case IActivityLogChangeType.CREATE: {
        eventType = AUDIT_EVENT_TYPE.TIME_LOG_ADDED.id;
        const duration = formatSecondsValue(activityLog.new_value ?? null) ?? "time";
        description = `Logged ${duration} on task "${context.taskName}"`;
        break;
      }
      case IActivityLogChangeType.DELETE: {
        eventType = AUDIT_EVENT_TYPE.TIME_LOG_DELETED.id;
        const duration = formatSecondsValue(activityLog.old_value ?? null) ?? "a";
        description = `Removed a ${duration} time log from task "${context.taskName}"`;
        break;
      }
      case IActivityLogChangeType.UPDATE:
      default: {
        eventType = AUDIT_EVENT_TYPE.TIME_LOG_UPDATED.id;
        if (isMove) {
          // "moved_to" is recorded on the task the log LEFT; "moved_from" on the task it ARRIVED at.
          description = `Time log ${activityLog.next_string === "moved_to" ? "moved from" : "moved to"} task "${context.taskName}"`;
        } else {
          const duration = formatSecondsValue(activityLog.new_value ?? null) ?? "a new duration";
          description = `Updated a time log on task "${context.taskName}" to ${duration}`;
        }
        break;
      }
    }

    logAuditEvent({
      organizationId: context.organizationId,
      teamId: context.teamId,
      actor: { userId: activityLog.user_id as string, name: context.actorName },
      eventType,
      description,
    });
  } catch (error) {
    log_error(error, { scope: "mirrorTimeLogToAuditLog", taskId: activityLog.task_id });
  }
}

/**
 * Call after a successful `insertToActivityLogs` write for a TIME_LOG attribute_type. Mirrors
 * time log create/update/delete (manual entries, timer-based entries, Time Entries page edits,
 * task moves, and overnight splits — every path funnels through `logTimeLogActivity` ->
 * `insertToActivityLogs`) into the workspace Audit Log (ticket 1121).
 */
export function mirrorTimeLogToAuditLog(
  activityLog: IActivityLog,
  captured?: Promise<TaskAuditContext | null>
): void {
  if (!activityLog.task_id || !activityLog.user_id) return;

  queueMicrotask(() => {
    writeTimeLogAudit(activityLog, captured).catch(() => {
      // writeTimeLogAudit already catches and logs internally; last-resort net.
    });
  });
}
