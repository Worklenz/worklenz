import TaskCommentsController from "../controllers/task-comments-controller";
import db from "../config/db";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { deleteObject, getTaskAttachmentKey, uploadBase64 } from "../shared/s3";

jest.mock("../config/db", () => ({
  connect: jest.fn(),
  query: jest.fn(),
}));

jest.mock("../shared/s3", () => ({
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
    expect(mockClientQuery).toHaveBeenLastCalledWith("ROLLBACK");
    expect(mockDeleteObject).toHaveBeenNthCalledWith(1, "comment-1/attachment-1.png");
    expect(mockDeleteObject).toHaveBeenNthCalledWith(2, "comment-1/attachment-2.png");
    expect(callOrder.indexOf("query:ROLLBACK")).toBeGreaterThan(callOrder.indexOf("upload:failure"));
    expect(callOrder.indexOf("delete:comment-1/attachment-1.png")).toBeGreaterThan(callOrder.indexOf("query:ROLLBACK"));
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});
