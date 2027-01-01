jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

jest.mock("../shared/utils", () => {
  const actual = jest.requireActual("../shared/utils");
  return {
    __esModule: true,
    log_error: jest.fn(),
    formatDuration: actual.formatDuration,
  };
});

jest.mock("../services/audit-log.service", () => ({
  __esModule: true,
  logAuditEvent: jest.fn(),
  resolveOrganizationIdForUserId: jest.fn(),
}));

import db from "../config/db";
import { logAuditEvent, resolveOrganizationIdForUserId } from "../services/audit-log.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";
import { captureTaskAuditContext, mirrorTaskFieldChangeToAuditLog, mirrorTimeLogToAuditLog } from "../services/activity-logs/task-field-audit.service";
import { IActivityLogAttributeTypes, IActivityLogChangeType } from "../services/activity-logs/interfaces";

const mockedDb = db as unknown as { query: jest.Mock };
const mockedLogAuditEvent = logAuditEvent as unknown as jest.Mock;
const mockedResolveOrg = resolveOrganizationIdForUserId as unknown as jest.Mock;

/** Flushes the queueMicrotask hop plus any already-queued promise continuations. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("mirrorTaskFieldChangeToAuditLog", () => {
  beforeEach(() => {
    mockedDb.query.mockReset();
    mockedLogAuditEvent.mockReset();
    mockedResolveOrg.mockReset();

    mockedDb.query.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes("FROM tasks t")) {
        return Promise.resolve({ rows: [{ task_name: "Fix login bug", team_id: "team-1", actor_name: "Gayan Thakshila" }] });
      }
      if (sql.includes("FROM task_statuses")) {
        const id = params[0];
        return Promise.resolve({ rows: [{ name: id === "status-old" ? "To Do" : "Done" }] });
      }
      if (sql.includes("FROM team_labels")) {
        return Promise.resolve({ rows: [{ name: "Urgent" }] });
      }
      return Promise.resolve({ rows: [] });
    });
    mockedResolveOrg.mockResolvedValue({ organizationId: "org-1", teamId: "team-1" });
  });

  const baseLog = {
    task_id: "task-1",
    user_id: "user-1",
  };

  it("skips attribute types outside the Task Drawer field set (comments, time logs, archive, attachments)", async () => {
    for (const attribute_type of ["comment", "time_log", "archive", "attachment", "project"]) {
      mirrorTaskFieldChangeToAuditLog({ ...baseLog, attribute_type, log_type: IActivityLogChangeType.UPDATE });
    }
    await flush();

    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
  });

  it("skips the NAME/DELETE write a task's own deletion makes (audited directly as task_deleted elsewhere)", async () => {
    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.NAME,
      log_type: IActivityLogChangeType.DELETE,
      old_value: "Fix login bug",
      new_value: null,
    });
    await flush();

    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
  });

  it("mirrors a NAME/UPDATE as task_updated with the old/new values passed through", async () => {
    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.NAME,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "Fix login buug",
      new_value: "Fix login bug",
    });
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledTimes(1);
    expect(mockedLogAuditEvent).toHaveBeenCalledWith({
      organizationId: "org-1",
      teamId: "team-1",
      actor: { userId: "user-1", name: "Gayan Thakshila" },
      eventType: AUDIT_EVENT_TYPE.TASK_UPDATED.id,
      description: 'Task "Fix login bug": Name changed',
      oldValue: "Fix login buug",
      newValue: "Fix login bug",
    });
  });

  it("resolves status ids to names before logging", async () => {
    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.STATUS,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "status-old",
      new_value: "status-new",
    });
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ oldValue: "To Do", newValue: "Done" })
    );
  });

  it("logs an assignment as added (null -> name), and an unassignment as removed (name -> null)", async () => {
    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.ASSIGNEES,
      log_type: IActivityLogChangeType.ASSIGN,
      next_string: "Chamika Perera",
    });
    await flush();
    expect(mockedLogAuditEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        oldValue: null,
        newValue: "Chamika Perera",
        description: 'Task "Fix login bug": Assignee added',
      })
    );

    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.ASSIGNEES,
      log_type: IActivityLogChangeType.UNASSIGN,
      next_string: "Chamika Perera",
    });
    await flush();
    expect(mockedLogAuditEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        oldValue: "Chamika Perera",
        newValue: null,
        description: 'Task "Fix login bug": Assignee removed',
      })
    );
  });

  it("resolves a label id to its name and logs it as added or removed", async () => {
    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.LABEL,
      log_type: IActivityLogChangeType.CREATE,
      new_value: "label-1",
    });
    await flush();
    expect(mockedLogAuditEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        oldValue: null,
        newValue: "Urgent",
        description: 'Task "Fix login bug": Label added',
      })
    );

    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.LABEL,
      log_type: IActivityLogChangeType.DELETE,
      new_value: "label-1",
    });
    await flush();
    expect(mockedLogAuditEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        oldValue: "Urgent",
        newValue: null,
        description: 'Task "Fix login bug": Label removed',
      })
    );
  });

  it("preserves a deleted label's name from next_string and falls back to the label id when missing", async () => {
    mockedDb.query.mockImplementation((sql: string) => {
      if (sql.includes("FROM tasks t")) {
        return Promise.resolve({ rows: [{ task_name: "Fix login bug", team_id: "team-1", actor_name: "Gayan Thakshila" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.LABEL,
      log_type: IActivityLogChangeType.DELETE,
      new_value: "label-deleted",
      next_string: "Urgent",
    });
    await flush();
    expect(mockedLogAuditEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        oldValue: "Urgent",
        newValue: null,
        description: 'Task "Fix login bug": Label removed',
      })
    );

    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.LABEL,
      log_type: IActivityLogChangeType.DELETE,
      new_value: "label-deleted",
    });
    await flush();
    expect(mockedLogAuditEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        oldValue: "label-deleted",
        newValue: null,
        description: 'Task "Fix login bug": Label removed',
      })
    );
  });

  it("logs nothing when the acting user's org/team cannot be resolved", async () => {
    mockedResolveOrg.mockResolvedValue(null);

    mirrorTaskFieldChangeToAuditLog({
      ...baseLog,
      attribute_type: IActivityLogAttributeTypes.NAME,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "A",
      new_value: "B",
    });
    await flush();

    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
  });

  it("logs nothing without a task_id or user_id", async () => {
    mirrorTaskFieldChangeToAuditLog({
      attribute_type: IActivityLogAttributeTypes.NAME,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "A",
      new_value: "B",
    });
    await flush();

    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
    expect(mockedDb.query).not.toHaveBeenCalled();
  });
});

describe("captureTaskAuditContext", () => {
  beforeEach(() => {
    mockedDb.query.mockReset();
    mockedLogAuditEvent.mockReset();
    mockedResolveOrg.mockReset();
    mockedResolveOrg.mockResolvedValue({ organizationId: "org-1", teamId: "team-1" });
  });

  it("audits an edit with the captured context after the task is gone", async () => {
    const activityLog = {
      task_id: "task-1",
      user_id: "user-1",
      attribute_type: IActivityLogAttributeTypes.NAME,
      log_type: IActivityLogChangeType.UPDATE,
    };
    mockedDb.query.mockResolvedValueOnce({ rows: [{ task_name: "Fix login bug", team_id: "team-1", actor_name: "Gayan" }] });
    mockedDb.query.mockResolvedValue({ rows: [] });

    const context = captureTaskAuditContext(activityLog);
    await context;
    mirrorTaskFieldChangeToAuditLog(activityLog, context);
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'Task "Fix login bug": Name changed' }),
    );
  });

  it("looks nothing up for writes that are not mirrored", () => {
    expect(captureTaskAuditContext({ task_id: "task-1", user_id: "user-1", attribute_type: "comment" })).toBeUndefined();
    expect(mockedDb.query).not.toHaveBeenCalled();
  });
});

describe("mirrorTimeLogToAuditLog", () => {
  beforeEach(() => {
    mockedDb.query.mockReset();
    mockedLogAuditEvent.mockReset();
    mockedResolveOrg.mockReset();

    mockedDb.query.mockImplementation((sql: string) => {
      if (sql.includes("FROM tasks t")) {
        return Promise.resolve({ rows: [{ task_name: "Fix login bug", team_id: "team-1", actor_name: "Gayan Thakshila" }] });
      }
      return Promise.resolve({ rows: [] });
    });
    mockedResolveOrg.mockResolvedValue({ organizationId: "org-1", teamId: "team-1" });
  });

  const baseLog = {
    task_id: "task-1",
    user_id: "user-1",
  };

  it("mirrors a CREATE as time_log_added with the duration in the description", async () => {
    mirrorTimeLogToAuditLog({
      ...baseLog,
      log_type: IActivityLogChangeType.CREATE,
      old_value: null,
      new_value: "5400",
    });
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith({
      organizationId: "org-1",
      teamId: "team-1",
      actor: { userId: "user-1", name: "Gayan Thakshila" },
      eventType: AUDIT_EVENT_TYPE.TIME_LOG_ADDED.id,
      description: 'Logged 1h 30m on task "Fix login bug"',
    });
  });

  it("mirrors a DELETE as time_log_deleted with the removed duration", async () => {
    mirrorTimeLogToAuditLog({
      ...baseLog,
      log_type: IActivityLogChangeType.DELETE,
      old_value: "120",
      new_value: null,
    });
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AUDIT_EVENT_TYPE.TIME_LOG_DELETED.id,
        description: 'Removed a 0h 2m time log from task "Fix login bug"',
      })
    );
  });

  it("mirrors a plain UPDATE as time_log_updated with the new duration", async () => {
    mirrorTimeLogToAuditLog({
      ...baseLog,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "60",
      new_value: "90",
    });
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AUDIT_EVENT_TYPE.TIME_LOG_UPDATED.id,
        description: 'Updated a time log on task "Fix login bug" to 1m 30s',
      })
    );
  });

  it("mirrors a task-to-task move as time_log_updated without treating the task id as a duration", async () => {
    mirrorTimeLogToAuditLog({
      ...baseLog,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "60",
      new_value: "task-2",
      next_string: "moved_to",
    });
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AUDIT_EVENT_TYPE.TIME_LOG_UPDATED.id,
        description: 'Time log moved from task "Fix login bug"',
      })
    );
  });

  it("describes the destination side of a move as moved to", async () => {
    mirrorTimeLogToAuditLog({
      ...baseLog,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "task-1",
      new_value: "60",
      next_string: "moved_from",
    });
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'Time log moved to task "Fix login bug"' })
    );
  });

  it("logs nothing when the acting user's org/team cannot be resolved", async () => {
    mockedResolveOrg.mockResolvedValue(null);

    mirrorTimeLogToAuditLog({
      ...baseLog,
      log_type: IActivityLogChangeType.CREATE,
      new_value: "60",
    });
    await flush();

    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
  });

  it("logs nothing without a task_id or user_id", async () => {
    mirrorTimeLogToAuditLog({
      log_type: IActivityLogChangeType.CREATE,
      new_value: "60",
    });
    await flush();

    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
    expect(mockedDb.query).not.toHaveBeenCalled();
  });
});
