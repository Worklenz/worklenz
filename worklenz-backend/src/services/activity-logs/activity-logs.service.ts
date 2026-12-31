import db from "../../config/db";
import {
  IActivityLog,
  IActivityLogAttributeTypes,
  IActivityLogChangeType,
} from "./interfaces";
import { log_error } from "../../shared/utils";
import moment from "moment";
import { getLoggedInUserIdFromSocket } from "../../socket.io/util";
import {
  captureTaskAuditContext,
  mirrorTaskFieldChangeToAuditLog,
  mirrorTimeLogToAuditLog,
  TaskAuditContext,
} from "./task-field-audit.service";

interface PendingAuditMirror {
  activityLog: IActivityLog;
  context?: Promise<TaskAuditContext | null>;
}

const pendingAuditMirrors = new WeakMap<object, PendingAuditMirror[]>();

function dispatchAuditMirror({ activityLog, context }: PendingAuditMirror) {
  if (activityLog.attribute_type === IActivityLogAttributeTypes.TIME_LOG) {
    mirrorTimeLogToAuditLog(activityLog, context);
  } else {
    mirrorTaskFieldChangeToAuditLog(activityLog, context);
  }
}

/** Call right after the caller's transaction COMMITs to dispatch the deferred audit events. */
export function flushPendingAuditMirrors(client: object) {
  const pending = pendingAuditMirrors.get(client);
  pendingAuditMirrors.delete(client);
  pending?.forEach(dispatchAuditMirror);
}

/** Call when the caller's transaction ROLLBACKs to drop the deferred audit events. */
export function discardPendingAuditMirrors(client: object) {
  pendingAuditMirrors.delete(client);
}

export async function insertToActivityLogs(activityLog: IActivityLog) {
  try {
    const {
      task_id,
      team_id,
      project_id,
      attribute_type,
      user_id,
      log_type,
      old_value,
      new_value,
      next_string,
      client,
    } = activityLog;

    const q = `
      INSERT INTO task_activity_logs (task_id, team_id, attribute_type, user_id, log_type, old_value, new_value, next_string, project_id)
      VALUES (
        $1,
        COALESCE($2, (SELECT team_id FROM projects WHERE id = (SELECT project_id FROM tasks WHERE tasks.id = $1))),
        $3,
        $4,
        $5,
        $6,
        $7,
        $8,
        COALESCE($9, (SELECT project_id FROM tasks WHERE tasks.id = $1)));
    `;
    const query = client ? client.query.bind(client) : db.query.bind(db);
    await query(q, [
      task_id,
      team_id,
      attribute_type,
      user_id,
      log_type,
      old_value,
      new_value,
      next_string,
      project_id,
    ]);

    // Additive: mirrors Task Drawer field edits and time log entries into the workspace Audit
    // Log (ticket 1121). Fire-and-forget and error-isolated — never affects this write or its
    // caller. Inside a caller transaction the mirror is deferred until the caller commits
    // (flushPendingAuditMirrors) so rolled-back work never reaches the Audit Log.
    const context = captureTaskAuditContext(activityLog);
    if (client) {
      // Not awaited: waiting for a second pool connection while holding one can starve the pool.
      const pending = pendingAuditMirrors.get(client) ?? [];
      pending.push({ activityLog, context });
      pendingAuditMirrors.set(client, pending);
    } else {
      await context;
      dispatchAuditMirror({ activityLog, context });
    }
  } catch (e) {
    log_error(e);
    // When participating in a caller transaction, fail the whole unit of work.
    if (activityLog.client) throw e;
  }
}

export async function getTaskDetails(task_id: string, column: string) {
  try {
    const q = `SELECT ${column}
               FROM tasks
               WHERE id = $1;`;
    const result = await db.query(q, [task_id]);
    const [data] = result.rows;
    return data;
  } catch (e) {
    log_error(e);
  }
}

export async function getTaskPhaseDetails(task_id: string) {
  try {
    const q = `SELECT phase_id FROM task_phase WHERE task_id = $1`;
    const result = await db.query(q, [task_id]);
    const [data] = result.rows;
    return data ? data : { phase_id: null };
  } catch (e) {
    log_error(e);
  }
}

export async function logStartDateChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    if (!task_id || !activityLog.socket) return;
    if (!moment(old_value).isSame(moment(new_value), "date")) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.log_type = IActivityLogChangeType.UPDATE;
      activityLog.attribute_type = IActivityLogAttributeTypes.START_DATE;
      activityLog.new_value = activityLog.new_value
        ? moment(activityLog.new_value).format("YYYY-MM-DD")
        : null;
      activityLog.old_value = activityLog.old_value
        ? moment(activityLog.old_value).format("YYYY-MM-DD")
        : null;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logEndDateChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    if (!task_id || !activityLog.socket) return;
    if (!moment(old_value).isSame(moment(new_value), "date")) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.log_type = IActivityLogChangeType.UPDATE;
      activityLog.attribute_type = IActivityLogAttributeTypes.END_DATE;
      activityLog.new_value = activityLog.new_value
        ? moment(activityLog.new_value).format("YYYY-MM-DD")
        : null;
      activityLog.old_value = activityLog.old_value
        ? moment(activityLog.old_value).format("YYYY-MM-DD")
        : null;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logNameChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    if (!task_id || !activityLog.socket) return;
    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.log_type = IActivityLogChangeType.UPDATE;
      activityLog.attribute_type = IActivityLogAttributeTypes.NAME;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logTotalMinutes(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    if (!task_id || !activityLog.socket) return;
    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.log_type = IActivityLogChangeType.UPDATE;
      activityLog.attribute_type = IActivityLogAttributeTypes.ESTIMATION;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logMemberAssignment(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    const q = `SELECT user_id, name
             FROM team_member_info_view
             WHERE team_member_id = $1;`;
    const teamMemberId =
      activityLog.assign_type === "ASSIGN" ? new_value : old_value;
    const result = await db.query(q, [teamMemberId]);
    const [data] = result.rows;

    if (!task_id || !activityLog.socket) return;
    if (old_value !== new_value) {
      activityLog.new_value = data.user_id || null;
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.log_type =
        activityLog.assign_type === "ASSIGN"
          ? IActivityLogChangeType.ASSIGN
          : IActivityLogChangeType.UNASSIGN;
      activityLog.attribute_type = IActivityLogAttributeTypes.ASSIGNEES;
      activityLog.next_string = data.name || null;

      insertToActivityLogs(activityLog);
    }
  } catch (error) {
    log_error(error);
  }
}

export async function logLabelsUpdate(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    const q = `SELECT EXISTS(SELECT task_id FROM task_labels WHERE task_id = $1 AND label_id = $2),
                      (SELECT name FROM team_labels WHERE id = $2) AS label_name`;
    const result = await db.query(q, [task_id, new_value]);
    const [data] = result.rows;
    activityLog.log_type = data.exists
      ? IActivityLogChangeType.CREATE
      : IActivityLogChangeType.DELETE;

    if (!task_id || !activityLog.socket) return;
    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.attribute_type = IActivityLogAttributeTypes.LABEL;
      activityLog.next_string = activityLog.next_string ?? data.label_name ?? null;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logStatusChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    if (!task_id || !activityLog.socket) return;
    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.attribute_type = IActivityLogAttributeTypes.STATUS;
      activityLog.log_type = IActivityLogChangeType.UPDATE;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logPriorityChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    if (!task_id || !activityLog.socket) return;
    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.attribute_type = IActivityLogAttributeTypes.PRIORITY;
      activityLog.log_type = IActivityLogChangeType.UPDATE;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logDescriptionChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;

    if (!task_id || !activityLog.socket) return;
    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.attribute_type = IActivityLogAttributeTypes.DESCRIPTION;
      activityLog.log_type = IActivityLogChangeType.UPDATE;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logPhaseChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;
    if (!task_id || !activityLog.socket) return;

    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.attribute_type = IActivityLogAttributeTypes.PHASE;
      activityLog.log_type = IActivityLogChangeType.UPDATE;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logProgressChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;
    if (!task_id || !activityLog.socket) return;

    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.attribute_type = IActivityLogAttributeTypes.PROGRESS;
      activityLog.log_type = IActivityLogChangeType.UPDATE;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

export async function logWeightChange(activityLog: IActivityLog) {
  try {
    const { task_id, new_value, old_value } = activityLog;
    if (!task_id || !activityLog.socket) return;

    if (old_value !== new_value) {
      activityLog.user_id = getLoggedInUserIdFromSocket(activityLog.socket);
      activityLog.attribute_type = IActivityLogAttributeTypes.WEIGHT;
      activityLog.log_type = IActivityLogChangeType.UPDATE;

      insertToActivityLogs(activityLog);
    }
  } catch (e) {
    log_error(e);
  }
}

/** Record comment create/update/delete from HTTP controllers (no socket required). */
export async function logCommentActivity(activityLog: {
  task_id?: string | null;
  user_id?: string | null;
  team_id?: string | null;
  log_type: IActivityLogChangeType;
  old_value?: string | null;
  new_value?: string | null;
}) {
  try {
    if (!activityLog.task_id || !activityLog.user_id) return;

    await insertToActivityLogs({
      task_id: activityLog.task_id,
      user_id: activityLog.user_id,
      team_id: activityLog.team_id || undefined,
      attribute_type: IActivityLogAttributeTypes.COMMENT,
      log_type: activityLog.log_type,
      old_value: activityLog.old_value ?? null,
      new_value: activityLog.new_value ?? null,
    });
  } catch (e) {
    log_error(e);
  }
}

/** Record time-log create/update/delete from HTTP/socket handlers (no socket required). */
export async function logTimeLogActivity(activityLog: {
  task_id?: string | null;
  user_id?: string | null;
  team_id?: string | null;
  log_type: IActivityLogChangeType;
  old_value?: string | number | null;
  new_value?: string | number | null;
  next_string?: string | null;
  client?: IActivityLog["client"];
}) {
  try {
    if (!activityLog.task_id || !activityLog.user_id) return;

    const toStoredString = (value: string | number | null | undefined) => {
      if (value === null || value === undefined || value === "") return null;
      return String(value);
    };

    await insertToActivityLogs({
      task_id: activityLog.task_id,
      user_id: activityLog.user_id,
      team_id: activityLog.team_id || undefined,
      attribute_type: IActivityLogAttributeTypes.TIME_LOG,
      log_type: activityLog.log_type,
      old_value: toStoredString(activityLog.old_value),
      new_value: toStoredString(activityLog.new_value),
      next_string: activityLog.next_string ?? null,
      client: activityLog.client,
    });
  } catch (e) {
    log_error(e);
    if (activityLog.client) throw e;
  }
}
