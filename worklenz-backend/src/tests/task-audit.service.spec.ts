jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

jest.mock("../services/audit-log.service", () => ({
  logAuditEvent: jest.fn(),
  actorFromSessionUser: jest.fn((user: { id?: string; name?: string; email?: string }) => ({
    userId: user.id ?? null,
    name: user.name?.trim() || user.email || "Unknown user",
  })),
}));

import db from "../config/db";
import { logAuditEvent } from "../services/audit-log.service";
import {
  logProjectFileUploadedFromSession,
  logTaskCreatedFromSession,
  logTaskDeletedFromSession,
  mirrorTaskActivityToAuditLog,
} from "../services/task-audit.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";
import {
  IActivityLogAttributeTypes,
  IActivityLogChangeType,
} from "../services/activity-logs/interfaces";

const mockedDb = db as unknown as { query: jest.Mock };
const mockedLogAuditEvent = logAuditEvent as jest.Mock;

/** Drain queued microtasks and promise continuations from fire-and-forget writes. */
const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

describe("task-audit.service", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("logs task created from session", () => {
    logTaskCreatedFromSession(
      { id: "u1", name: "Ada", organization_id: "org-1", team_id: "team-1" } as any,
      "Ship audit log"
    );

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        teamId: "team-1",
        eventType: AUDIT_EVENT_TYPE.TASK_CREATED.id,
        description: 'Created task "Ship audit log"',
      })
    );
  });

  it("skips task created when organization is missing", () => {
    logTaskCreatedFromSession({ id: "u1", name: "Ada", team_id: "team-1" } as any, "X");
    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
  });

  it("logs task deleted from session", () => {
    logTaskDeletedFromSession(
      { id: "u1", name: "Ada", organization_id: "org-1", team_id: "team-1" } as any,
      "Old task"
    );

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AUDIT_EVENT_TYPE.TASK_DELETED.id,
        description: 'Deleted task "Old task"',
        oldValue: "Old task",
      })
    );
  });

  it("logs project file uploads", () => {
    logProjectFileUploadedFromSession(
      { id: "u1", name: "Ada", organization_id: "org-1", team_id: "team-1" } as any,
      "spec.pdf",
      "project-1"
    );

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AUDIT_EVENT_TYPE.PROJECT_FILE_UPLOADED.id,
        description: 'Uploaded file "spec.pdf"',
        newValue: "spec.pdf",
      })
    );
  });

  it("mirrors drawer activity updates into task_updated audit events", async () => {
    mockedDb.query.mockImplementation((sql: string) => {
      if (String(sql).includes("COALESCE") || String(sql).includes("organization_id")) {
        return Promise.resolve({ rows: [{ organization_id: "org-1" }] });
      }
      if (String(sql).includes("FROM users")) {
        return Promise.resolve({ rows: [{ name: "Ada", email: "a@example.com" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    mirrorTaskActivityToAuditLog({
      task_id: "task-1",
      team_id: "team-1",
      user_id: "u1",
      attribute_type: IActivityLogAttributeTypes.STATUS,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "todo",
      new_value: "done",
    });

    await flush();
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        eventType: AUDIT_EVENT_TYPE.TASK_UPDATED.id,
      })
    );
  });

  it("resolves phase UUIDs to phase names in audit details", async () => {
    const phaseNames: Record<string, string> = {
      "f13c805b-631f-4e9c-a175-20ef82bb0502": "new phase 2",
      "49009386-848e-4753-971e-fd64cbba5b6e": "new phase 1",
    };

    mockedDb.query.mockImplementation((sql: string, params?: unknown[]) => {
      if (String(sql).includes("organization_id") || String(sql).includes("COALESCE")) {
        return Promise.resolve({ rows: [{ organization_id: "org-1" }] });
      }
      if (String(sql).includes("FROM users")) {
        return Promise.resolve({ rows: [{ name: "Chirath", email: "c@example.com" }] });
      }
      if (String(sql).includes("FROM project_phases")) {
        const id = String(params?.[0] ?? "");
        return Promise.resolve({
          rows: phaseNames[id] ? [{ name: phaseNames[id] }] : [],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    mirrorTaskActivityToAuditLog({
      task_id: "task-1",
      team_id: "team-1",
      user_id: "u1",
      attribute_type: IActivityLogAttributeTypes.PHASE,
      log_type: IActivityLogChangeType.UPDATE,
      old_value: "49009386-848e-4753-971e-fd64cbba5b6e",
      new_value: "f13c805b-631f-4e9c-a175-20ef82bb0502",
    });

    await flush();
    await flush();

    expect(mockedLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AUDIT_EVENT_TYPE.TASK_UPDATED.id,
        description: "Updated the phase: new phase 2",
        oldValue: "new phase 1",
        newValue: "new phase 2",
      })
    );
  });

  it("does not mirror task-deletion activity rows (controllers log TASK_DELETED)", async () => {
    mirrorTaskActivityToAuditLog({
      task_id: undefined,
      team_id: "team-1",
      user_id: "u1",
      attribute_type: IActivityLogAttributeTypes.NAME,
      log_type: IActivityLogChangeType.DELETE,
      old_value: "Gone",
      new_value: null,
    });

    await flush();
    await flush();

    expect(mockedLogAuditEvent).not.toHaveBeenCalled();
  });
});
