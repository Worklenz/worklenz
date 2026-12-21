import TaskCommentsController from "../controllers/task-comments-controller";
import db from "../config/db";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { deleteObject, getTaskAttachmentKey, uploadBase64 } from "../shared/storage";

jest.mock("../config/db", () => ({
  connect: jest.fn(),
  query: jest.fn(),
}));

jest.mock("../shared/storage", () => ({
  deleteObject: jest.fn(),
  getKey: jest.fn(),
  getRootDir: jest.fn(),
  getTaskAttachmentKey: jest.fn(),
  createPresignedUrlWithClient: jest.fn(),
  uploadBase64: jest.fn(),
}));

const mockClientQuery = jest.fn();
const mockRelease = jest.fn();
const mockUploadBase64 = uploadBase64 as jest.Mock;
const mockDeleteObject = deleteObject as jest.Mock;
const mockGetTaskAttachmentKey = getTaskAttachmentKey as jest.Mock;

describe("task comment attachment creation transactions", () => {
  let callOrder: string[];
  let attachmentRowCount: number;
  const handlers: Array<[string, "create" | "createAttachment"]> = [
    ["text comment", "create"],
    ["attachment-only comment", "createAttachment"],
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    callOrder = [];
    attachmentRowCount = 0;

    mockClientQuery.mockImplementation(async (sql: string) => {
      callOrder.push(`query:${sql.trim().split(/\s+/)[0]}`);
      if (sql === "SELECT create_task_comment($1) AS comment;") {
        return {
          rows: [{
            comment: {
              id: "comment-1",
              task_name: "Task",
              project_id: "project-1",
              project_name: "Project",
              team_name: "Team",
            },
          }],
        };
      }
      if (sql.includes("INSERT INTO task_comments")) {
        return { rows: [{ id: "comment-1" }] };
      }
      if (sql.includes("INSERT INTO task_comment_attachments")) {
        attachmentRowCount += 1;
        return { rows: [{ id: `attachment-${attachmentRowCount}`, type: "png" }] };
      }
      return { rows: [] };
    });

    (db.connect as jest.Mock).mockResolvedValue({
      query: mockClientQuery,
      release: mockRelease,
    });
    mockGetTaskAttachmentKey.mockImplementation(
      (_teamId: string, _projectId: string, _taskId: string, commentId: string, attachmentId: string) =>
        `${commentId}/${attachmentId}.png`
    );
    mockUploadBase64
      .mockImplementationOnce(async () => {
        callOrder.push("upload:success");
        return "https://storage/first.png";
      })
      .mockImplementationOnce(async () => {
        callOrder.push("upload:failure");
        return null;
      });
    mockDeleteObject.mockImplementation(async (key: string) => {
      callOrder.push(`delete:${key}`);
      return {};
    });
  });

  it.each(handlers)("rolls back %s and cleans up attempted uploads", async (_description, handler) => {
    const req = createMockRequest({
      body: {
        mentions: [],
        content: "",
        task_id: "task-1",
        attachments: [
          { file_name: "first.png", file: "data:image/png;base64,Zmlyc3Q=", size: 5, project_id: "project-1" },
          { file_name: "second.png", file: "data:image/png;base64,c2Vjb25k", size: 6, project_id: "project-1" },
        ],
      },
    });
    const res = createMockResponse();

    const createComment = handler === "create" ? TaskCommentsController.create : TaskCommentsController.createAttachment;
    await createComment(req, res);

    expect(res.body).toMatchObject({ done: false, message: "Attachment upload failed" });
    expect(mockClientQuery.mock.calls.some(([sql]) => sql === "COMMIT")).toBe(false);
    expect(mockClientQuery.mock.calls.some(([sql]) => sql.includes("UPDATE tasks"))).toBe(false);
    expect(mockClientQuery).toHaveBeenLastCalledWith("ROLLBACK");
    expect(mockDeleteObject).toHaveBeenNthCalledWith(1, "comment-1/attachment-1.png");
    expect(mockDeleteObject).toHaveBeenNthCalledWith(2, "comment-1/attachment-2.png");
    expect(callOrder.indexOf("query:ROLLBACK")).toBeGreaterThan(callOrder.indexOf("upload:failure"));
    expect(callOrder.indexOf("delete:comment-1/attachment-1.png")).toBeGreaterThan(callOrder.indexOf("query:ROLLBACK"));
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});

describe("task comment attachment deletion transactions", () => {
  let callOrder: string[];
  let deleteRowCount: number;
  let commentContent: string;

  beforeEach(() => {
    jest.clearAllMocks();
    callOrder = [];
    deleteRowCount = 1;
    commentContent = "";

    mockClientQuery.mockImplementation(async (sql: string) => {
      callOrder.push(`query:${sql.trim().split(/\s+/)[0]}`);
      if (sql.includes("SELECT tca.task_id")) {
        return { rows: [{ task_id: "task-1", comment_id: "comment-1", project_id: "project-1" }] };
      }
      if (sql.includes("FROM task_comments") && sql.includes("FOR UPDATE")) {
        return { rowCount: deleteRowCount, rows: [{ id: "comment-1" }] };
      }
      if (sql.includes("DELETE FROM task_comment_attachments")) {
        return { rowCount: deleteRowCount, rows: [] };
      }
      if (sql.includes("SELECT text_content")) {
        return { rows: [{ text_content: commentContent }] };
      }
      if (sql.includes("SELECT EXISTS")) {
        return { rows: [{ has_attachments: false }] };
      }
      if (sql.includes("UPDATE task_comments")) {
        return { rowCount: 1, rows: [{ id: "comment-1" }] };
      }
      return { rows: [] };
    });

    (db.connect as jest.Mock).mockResolvedValue({
      query: mockClientQuery,
      release: mockRelease,
    });
  });

  const createDeleteRequest = (userId = "user-123") => createMockRequest({
    params: { id: "attachment-1", taskId: "task-1" },
    user: { id: userId },
  });

  it("soft-deletes the owned text-free comment and removes project links before commit", async () => {
    const req = createDeleteRequest();
    const res = createMockResponse();

    await TaskCommentsController.deleteAttachmentById(req, res);

    const softDeleteIndex = mockClientQuery.mock.calls.findIndex(([sql]) =>
      sql.includes("SET is_deleted = TRUE")
    );
    const linkCleanupIndex = mockClientQuery.mock.calls.findIndex(([sql]) =>
      sql.includes("DELETE FROM project_links")
    );
    const commitIndex = mockClientQuery.mock.calls.findIndex(([sql]) => sql === "COMMIT");

    expect(softDeleteIndex).toBeGreaterThan(-1);
    expect(linkCleanupIndex).toBeGreaterThan(softDeleteIndex);
    expect(commitIndex).toBeGreaterThan(linkCleanupIndex);
    expect(res.body).toMatchObject({ done: true });
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it("returns failure and rolls back when the requester does not own the comment", async () => {
    deleteRowCount = 0;
    const req = createDeleteRequest("another-user");
    const res = createMockResponse();

    await TaskCommentsController.deleteAttachmentById(req, res);

    expect(res.body).toMatchObject({
      done: false,
      message: "Attachment not found or you don't have permission to delete it",
    });
    expect(mockClientQuery).toHaveBeenLastCalledWith("ROLLBACK");
    expect(mockClientQuery.mock.calls.some(([sql]) => sql.includes("SET is_deleted = TRUE"))).toBe(false);
    expect(mockClientQuery.mock.calls.some(([sql]) => sql.includes("DELETE FROM project_links"))).toBe(false);
  });

  it("does not soft-delete a comment that still has text after attachment deletion", async () => {
    commentContent = "Existing text";
    const req = createDeleteRequest();
    const res = createMockResponse();

    await TaskCommentsController.deleteAttachmentById(req, res);

    expect(res.body).toMatchObject({ done: true });
    expect(mockClientQuery.mock.calls.some(([sql]) => sql.includes("SET is_deleted = TRUE"))).toBe(false);
    expect(mockClientQuery.mock.calls.some(([sql]) => sql.includes("DELETE FROM project_links"))).toBe(false);
    expect(mockClientQuery.mock.calls.some(([sql]) => sql === "COMMIT")).toBe(true);
  });
});

describe("task comment update restoration transactions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClientQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FOR UPDATE")) {
        return { rowCount: 1, rows: [{ id: "comment-1" }] };
      }
      if (sql.includes("SELECT EXISTS")) {
        return { rows: [{ has_attachments: true }] };
      }
      if (sql.includes("UPDATE task_comments")) {
        return {
          rows: [{
            id: "comment-1",
            task_id: "task-1",
            user_id: "user-123",
            team_member_id: "member-1",
            created_at: "2025-01-01T00:00:00.000Z",
            updated_at: "2025-01-02T00:00:00.000Z",
          }],
        };
      }
      return { rows: [] };
    });

    (db.connect as jest.Mock).mockResolvedValue({
      query: mockClientQuery,
      release: mockRelease,
    });
    (db.query as jest.Mock).mockResolvedValue({ rows: [] });
  });

  it("clears both attachment-cleanup deletion flags when text is added", async () => {
    const req = createMockRequest({
      params: { id: "comment-1" },
      body: { content: "Restored text", mentions: [] },
    });
    const res = createMockResponse();

    await TaskCommentsController.update(req, res);

    const [updateSql, updateParams] = mockClientQuery.mock.calls.find(([sql]) =>
      sql.includes("UPDATE task_comments")
    );
    expect(updateSql).toContain("WHEN is_deleted_by_attachment_cleanup AND ($3 OR $4) THEN FALSE");
    expect(updateSql.match(/WHEN is_deleted_by_attachment_cleanup AND \(\$3 OR \$4\) THEN FALSE/g)).toHaveLength(2);
    expect(updateParams).toEqual(["comment-1", "user-123", true, true]);
    expect(res.body).toMatchObject({ done: true, body: { content: "Restored text" } });
  });
});
