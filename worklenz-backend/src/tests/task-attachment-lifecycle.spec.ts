import path from "path";

import db from "../config/db";
import * as storage from "../shared/storage";
import { IO } from "../shared/io";
jest.mock("../shared/slack", () => ({
  send_to_slack: jest.fn(),
}));

let consoleErrorSpy: jest.SpyInstance;
import AttachmentController from "../controllers/attachment-controller";
import TasksController from "../controllers/tasks-controller";
import { runTaskAttachmentsCleanup } from "../cron_jobs/task-attachments-cleanup-job";
import { resolveAssigneeTaskScope, buildAssigneeScopeFilter } from "../shared/assignee-task-scope";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
    pool: { connect: jest.fn() },
  },
}));

jest.mock("../shared/storage", () => ({
  createPresignedUploadUrl: jest.fn(),
  createPresignedUrlWithClient: jest.fn(),
  copyObject: jest.fn(),
  deleteObject: jest.fn(),
  getAvatarKey: jest.fn(),
  getKey: jest.fn((teamId: string, projectId: string, id: string, type: string) =>
    `local-server/${teamId}/${projectId}/${id}.${type}`,
  ),
  getRootDir: jest.fn(() => "local-server"),
  getObjectSize: jest.fn(),
  uploadBase64: jest.fn(),
  uploadBuffer: jest.fn(),
}));

jest.mock("../shared/s3", () => {
  throw new Error("tasks-controller must use ../shared/storage, not ../shared/s3");
});

jest.mock("../shared/io", () => ({
  IO: {
    getInstance: jest.fn(),
    getSocketById: jest.fn(),
    emitToProjectRoom: jest.fn(),
  },
}));



jest.mock("../shared/assignee-task-scope", () => ({
  resolveAssigneeTaskScope: jest.fn(),
  buildAssigneeScopeFilter: jest.fn(() => ({ clause: "", params: [] })),
  buildMultiProjectAssigneeScopeClause: jest.fn(() => ({ clause: "", params: [] })),
  isAssigneeScopeReadonlyForTask: jest.fn(() => false),
  isAssigneeScopeSessionExempt: jest.fn(() => true),
}));

jest.mock("../services/security-policy.service", () => ({
  handleSecurityPolicyError: jest.fn(() => Promise.resolve(null)),
}));

const createMockRes = () => {
  const res: Record<string, jest.Mock> = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const createMockReq = (overrides: Record<string, unknown> = {}) => ({
  user: { id: "user-1", team_id: "team-1" },
  body: {},
  params: {},
  query: {},
  ...overrides,
});

const emitMock = jest.fn();
const toMock = jest.fn(() => ({ emit: emitMock }));

describe("task attachment pending/active lifecycle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    (IO.getInstance as jest.Mock).mockReturnValue({ to: toMock });
    (storage.deleteObject as jest.Mock).mockResolvedValue(true);
    (resolveAssigneeTaskScope as jest.Mock).mockResolvedValue({ isRestricted: false });
    (buildAssigneeScopeFilter as jest.Mock).mockReturnValue({ clause: "", params: [] });
  });

  describe("migration 1796900000000_add_status_to_task_attachments", () => {
    const migrationPath = path.resolve(
      __dirname,
      "../../database/pg-migrations/1796900000000_add_status_to_task_attachments.js",
    );

    it("adds status column, check constraint, and partial pending index idempotently", async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const migration = require(migrationPath) as {
        up: (pgm: { sql: (s: string) => void }) => Promise<void>;
        down: (pgm: { sql: (s: string) => void }) => Promise<void>;
      };
      const upSql: string[] = [];
      await migration.up({ sql: (s) => upSql.push(s) });
      const combinedUp = upSql.join("\n");

      expect(combinedUp).toMatch(/ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'/);
      expect(combinedUp).toMatch(/task_attachments_status_check/);
      expect(combinedUp).toMatch(/CHECK \(status IN \('pending', 'active'\)\)/);
      expect(combinedUp).toMatch(/CREATE INDEX IF NOT EXISTS idx_task_attachments_status/);
      expect(combinedUp).toMatch(/WHERE status = 'pending'/);

      const downSql: string[] = [];
      await migration.down({ sql: (s) => downSql.push(s) });
      const combinedDown = downSql.join("\n");

      expect(combinedDown).toMatch(/DROP INDEX IF EXISTS idx_task_attachments_status/);
      expect(combinedDown).toMatch(/DROP CONSTRAINT IF EXISTS task_attachments_status_check/);
      expect(combinedDown).toMatch(/DROP COLUMN IF EXISTS status/);
    });
  });

  describe("AttachmentController.presignTaskAttachment", () => {
    it("inserts a row with status='pending'", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "task-1", project_id: "proj-1", team_id: "team-1" }] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      (storage.createPresignedUploadUrl as jest.Mock).mockResolvedValue("https://upload.example/put");

      const req = createMockReq({
        body: {
          task_id: "task-1",
          project_id: "proj-1",
          filename: "report.pdf",
          size: 1024,
          mime_type: "application/pdf",
        },
      });
      const res = createMockRes();

      await AttachmentController.presignTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(200);
      const insertCall = (db.query as jest.Mock).mock.calls[1];
      expect(insertCall[0]).toMatch(/INSERT INTO task_attachments.*status/s);
      expect(insertCall[0]).toMatch(/'pending'/);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          done: true,
          body: expect.objectContaining({ upload_url: "https://upload.example/put" }),
        }),
      );
    });
  });

  describe("AttachmentController.confirmTaskAttachment", () => {
    const pendingRow = {
      id: "att-1",
      name: "report.pdf",
      size: 100,
      type: "pdf",
      task_id: "task-1",
      project_id: "proj-1",
      team_id: "team-1",
      status: "pending",
      created_at: "2026-01-01T00:00:00.000Z",
      current_project_id: "proj-1",
    };

    it("flips a pending row to active with verified size, scoped to task_id and team_id", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rowCount: 1, rows: [pendingRow] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "att-1" }] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      (storage.getObjectSize as jest.Mock).mockResolvedValue(2048);

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      const [selectSql, selectParams] = (db.query as jest.Mock).mock.calls[0];
      expect(selectSql).toMatch(/team_id = \$2/);
      expect(selectSql).toMatch(/task_id = \$3/);
      expect(selectParams).toEqual(["att-1", "team-1", "task-1"]);

      const [updateSql, updateParams] = (db.query as jest.Mock).mock.calls[1];
      expect(updateSql).toMatch(/SET status = 'active', size = \$1, project_id = \$5/);
      expect(updateSql).toMatch(/team_id = \$3/);
      expect(updateSql).toMatch(/task_id = \$4/);
      expect(updateSql).toMatch(/status = 'pending'/);
      expect(updateParams).toEqual([2048, "att-1", "team-1", "task-1", "proj-1"]);

      expect(toMock).toHaveBeenCalledWith("proj-1");
      expect(emitMock).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          done: true,
          body: expect.objectContaining({ id: "att-1", size: "2 KB" }),
        }),
      );
    });

    it("returns 404 and does not delete when the attachment is not on the given task", async () => {
      (db.query as jest.Mock).mockResolvedValueOnce({ rowCount: 0, rows: [] });

      const req = createMockReq({ body: { file_id: "att-active", task_id: "task-2" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(storage.getObjectSize).not.toHaveBeenCalled();
      expect(storage.deleteObject).not.toHaveBeenCalled();
      expect(db.query).toHaveBeenCalledTimes(1);
    });

    it("deletes only pending rows when object is missing in storage", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rowCount: 1, rows: [pendingRow] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      (storage.getObjectSize as jest.Mock).mockResolvedValue(null);

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(400);
      const [deleteSql, deleteParams] = (db.query as jest.Mock).mock.calls[1];
      expect(deleteSql).toMatch(/DELETE FROM task_attachments/);
      expect(deleteSql).toMatch(/status = 'pending'/);
      expect(deleteParams).toEqual(["att-1", "team-1", "task-1"]);
    });

    it("does not delete storage object if an oversized row flipped to active before delete", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rowCount: 1, rows: [pendingRow] })
        .mockResolvedValueOnce({ rowCount: 0, rows: [] });
      (storage.getObjectSize as jest.Mock).mockResolvedValue(300 * 1024 * 1024);

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(400);
      const [deleteSql] = (db.query as jest.Mock).mock.calls[1];
      expect(deleteSql).toMatch(/status = 'pending'/);
      expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    it("deletes storage object and pending row when uploaded object exceeds max size", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rowCount: 1, rows: [pendingRow] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "att-1" }] });
      (storage.getObjectSize as jest.Mock).mockResolvedValue(300 * 1024 * 1024);

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(storage.deleteObject).toHaveBeenCalledWith("local-server/team-1/proj-1/att-1.pdf");
    });

    it("repeats the follow-up work when the row is already active", async () => {
      (db.query as jest.Mock).mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ ...pendingRow, status: "active" }],
      });

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(db.query).toHaveBeenCalledTimes(2);
      expect((db.query as jest.Mock).mock.calls[1][0]).toContain("UPDATE tasks SET updated_at");
      expect(storage.deleteObject).not.toHaveBeenCalled();
      expect(emitMock).toHaveBeenCalled();
    });

    it("copies the object to the new project when the task moved during the upload", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ ...pendingRow, current_project_id: "proj-2" }] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: "att-1" }] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      (storage.getObjectSize as jest.Mock).mockResolvedValue(512);
      (storage.copyObject as jest.Mock).mockResolvedValue(true);

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(storage.copyObject).toHaveBeenCalledWith(
        "local-server/team-1/proj-1/att-1.pdf",
        "local-server/team-1/proj-2/att-1.pdf",
      );
      expect((db.query as jest.Mock).mock.calls[1][1]).toEqual([512, "att-1", "team-1", "task-1", "proj-2"]);
      expect(toMock).toHaveBeenCalledWith("proj-2");
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it("keeps the row pending when that copy fails", async () => {
      (db.query as jest.Mock).mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ ...pendingRow, current_project_id: "proj-2" }],
      });
      (storage.getObjectSize as jest.Mock).mockResolvedValue(512);
      (storage.copyObject as jest.Mock).mockResolvedValue(false);

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(db.query).toHaveBeenCalledTimes(1);
    });

    it("re-reads after a lost update and succeeds if a parallel confirm won", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rowCount: 1, rows: [pendingRow] })
        .mockResolvedValueOnce({ rowCount: 0, rows: [] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ ...pendingRow, status: "active" }] });
      (storage.getObjectSize as jest.Mock).mockResolvedValue(512);

      const req = createMockReq({ body: { file_id: "att-1", task_id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.confirmTaskAttachment(req as never, res as never);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(emitMock).toHaveBeenCalled();
    });
  });

  describe("read and delete filtering", () => {
    it("get filters to active rows only", async () => {
      (db.query as jest.Mock).mockResolvedValueOnce({ rows: [] });

      const req = createMockReq({ params: { id: "task-1" } });
      const res = createMockRes();

      await AttachmentController.get(req as never, res as never);

      const [sql] = (db.query as jest.Mock).mock.calls[0];
      expect(sql).toMatch(/status = 'active'/);
    });

    it("getByProjectId filters to active rows in both data and count queries", async () => {
      (db.query as jest.Mock).mockResolvedValueOnce({
        rows: [{ attachments: { total: 0, data: [] } }],
      });

      const req = createMockReq({ params: { id: "proj-1" }, query: {} });
      const res = createMockRes();

      await AttachmentController.getByProjectId(req as never, res as never);

      const [sql] = (db.query as jest.Mock).mock.calls[0];
      const matches = sql.match(/task_attachments\.status = 'active'/g) || [];
      expect(matches).toHaveLength(2);
    });

    it("download filters to active rows only", async () => {
      (db.query as jest.Mock).mockResolvedValueOnce({ rows: [] });

      const req = createMockReq({ query: { id: "att-1", file: "report.pdf" } });
      const res = createMockRes();

      await AttachmentController.download(req as never, res as never);

      const [sql] = (db.query as jest.Mock).mock.calls[0];
      expect(sql).toMatch(/status = 'active'/);
      expect(storage.createPresignedUrlWithClient).not.toHaveBeenCalled();
    });

    it("deleteById still deletes pending rows without filtering by active status", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({
          rows: [
            {
              team_id: "team-1",
              project_id: "proj-1",
              id: "att-pending",
              type: "pdf",
              task_id: "task-1",
            },
          ],
        })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const req = createMockReq({ params: { id: "att-pending" } });
      const res = createMockRes();

      await AttachmentController.deleteById(req as never, res as never);

      const [sql] = (db.query as jest.Mock).mock.calls[0];
      expect(sql).toMatch(/DELETE\s+FROM task_attachments\s+WHERE id = \$1/i);
      expect(sql).not.toMatch(/status\s*=\s*'active'/i);
      expect(storage.deleteObject).toHaveBeenCalledWith(
        "local-server/team-1/proj-1/att-pending.pdf",
      );
    });
  });

  describe("AttachmentController.createTaskAttachment (legacy)", () => {
    const insertedRow = {
      id: "att-legacy-1",
      name: "doc.pdf",
      size: 1024,
      type: "pdf",
      created_at: "2026-01-01T00:00:00.000Z",
      url: "https://storage/local-server/team-1/proj-1/att-legacy-1.pdf",
    };

    it("deletes the row when uploadBase64 returns null", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rows: [insertedRow] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      (storage.uploadBase64 as jest.Mock).mockResolvedValue(null);

      const req = createMockReq({
        body: {
          file: "data:application/pdf;base64,AAAA",
          file_name: "doc.pdf",
          task_id: "task-1",
          project_id: "proj-1",
          size: 1024,
          type: "pdf",
        },
      });
      const res = createMockRes();

      await AttachmentController.createTaskAttachment(req as never, res as never);

      expect(db.query).toHaveBeenNthCalledWith(
        2,
        "DELETE FROM task_attachments WHERE id = $1;",
        ["att-legacy-1"],
      );
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({ done: false, message: "Attachment upload failed" }),
      );
    });

    it("deletes the row when uploadBase64 throws", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rows: [insertedRow] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      (storage.uploadBase64 as jest.Mock).mockRejectedValue(new Error("storage down"));

      const req = createMockReq({
        body: {
          file: "data:application/pdf;base64,AAAA",
          file_name: "doc.pdf",
          task_id: "task-1",
          project_id: "proj-1",
          size: 1024,
          type: "pdf",
        },
      });
      const res = createMockRes();

      await AttachmentController.createTaskAttachment(req as never, res as never);

      expect(db.query).toHaveBeenNthCalledWith(
        2,
        "DELETE FROM task_attachments WHERE id = $1;",
        ["att-legacy-1"],
      );
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ done: false }));
    });
  });

  describe("TasksController.uploadAttachment", () => {
    it("deletes failed rows, omits failed ids, and keeps succeeded ids", async () => {
      (db.query as jest.Mock)
        .mockResolvedValueOnce({ rows: [{ id: "ok-1", type: "png" }] })
        .mockResolvedValueOnce({ rows: [{ id: "fail-null", type: "png" }] })
        .mockResolvedValueOnce({ rows: [{ id: "fail-throw", type: "png" }] })
        .mockResolvedValue({ rowCount: 1, rows: [] });

      (storage.uploadBase64 as jest.Mock)
        .mockResolvedValueOnce("https://storage/ok-1.png")
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error("upload boom"));

      const ids = await TasksController.uploadAttachment(
        [
          { file: "data:image/png;base64,1", file_name: "a.png", project_id: "proj-1", size: 10 },
          { file: "data:image/png;base64,2", file_name: "b.png", project_id: "proj-1", size: 10 },
          { file: "data:image/png;base64,3", file_name: "c.png", project_id: "proj-1", size: 10 },
        ],
        "team-1",
        "user-1",
      );

      expect(ids).toEqual(["ok-1"]);
      const deleteCalls = (db.query as jest.Mock).mock.calls.filter(([sql]) =>
        String(sql).includes("DELETE FROM task_attachments"),
      );
      expect(deleteCalls).toHaveLength(2);
      expect(deleteCalls.map(([, params]) => params[0]).sort()).toEqual([
        "fail-null",
        "fail-throw",
      ]);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });

  describe("runTaskAttachmentsCleanup", () => {
    const createLockClient = (options: {
      acquired?: boolean;
      staleRows?: Array<{ id: string; team_id: string; project_id: string; type: string }>;
      cleanupError?: Error;
    } = {}) => {
      const query = jest.fn().mockImplementation((sql: string) => {
        if (sql.includes("pg_try_advisory_lock")) {
          return Promise.resolve({ rows: [{ acquired: options.acquired ?? true }] });
        }
        if (sql.includes("DELETE FROM task_attachments")) {
          if (options.cleanupError) return Promise.reject(options.cleanupError);
          const rows = options.staleRows ?? [];
          return Promise.resolve({ rowCount: rows.length, rows });
        }
        return Promise.resolve({ rows: [] });
      });
      const client = { query, release: jest.fn() };
      (db.pool.connect as jest.Mock).mockResolvedValue(client);
      return client;
    };

    it("deletes stale pending rows (2 hour threshold) and their objects under its own advisory lock", async () => {
      const client = createLockClient({
        staleRows: [
          { id: "stale-1", team_id: "team-1", project_id: "proj-1", type: "pdf" },
        ],
      });

      await expect(runTaskAttachmentsCleanup()).resolves.toBe(1);

      const lockCall = client.query.mock.calls.find(([sql]) =>
        String(sql).includes("pg_try_advisory_lock"),
      );
      expect(lockCall?.[1]).toEqual([900201]);

      const deleteCall = client.query.mock.calls.find(([sql]) =>
        String(sql).includes("DELETE FROM task_attachments"),
      );
      expect(deleteCall?.[0]).toMatch(/status = 'pending'/);
      expect(deleteCall?.[1][0]).toBe(120);
      expect(storage.deleteObject).toHaveBeenCalledWith(
        "local-server/team-1/proj-1/stale-1.pdf",
      );

      expect(
        client.query.mock.calls.some(([sql]) => String(sql).includes("pg_advisory_unlock")),
      ).toBe(true);
      expect(client.release).toHaveBeenCalledTimes(1);
    });

    it("skips cleanup when advisory lock is not acquired", async () => {
      const client = createLockClient({ acquired: false });

      await expect(runTaskAttachmentsCleanup()).resolves.toBeNull();

      expect(
        client.query.mock.calls.some(([sql]) => String(sql).includes("DELETE FROM task_attachments")),
      ).toBe(false);
      expect(
        client.query.mock.calls.some(([sql]) => String(sql).includes("pg_advisory_unlock")),
      ).toBe(false);
      expect(client.release).toHaveBeenCalledTimes(1);
    });

    it("logs errors and still releases lock and connection", async () => {
      const error = new Error("cleanup boom");
      const client = createLockClient({ cleanupError: error });

      await expect(runTaskAttachmentsCleanup()).resolves.toBeNull();

      expect(consoleErrorSpy).toHaveBeenCalledWith(error);
      expect(
        client.query.mock.calls.some(([sql]) => String(sql).includes("pg_advisory_unlock")),
      ).toBe(true);
      expect(client.release).toHaveBeenCalledTimes(1);
    });
  });
});
