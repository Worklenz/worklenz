const mockQuery = jest.fn();
const mockSign = jest.fn(async (key: string, _name: string, _seconds: number): Promise<string | null> => `signed:${key}`);

jest.mock("../config/db", () => ({ __esModule: true, default: { query: (...args: unknown[]) => mockQuery(...args) } }));
jest.mock("../shared/private-portal-files", () => ({
  signPortalFile: (key: string, name: string, seconds: number) => mockSign(key, name, seconds),
}));

import AttachmentController from "../controllers/attachment-controller";
import ProjectCommentsController from "../controllers/project-comments-controller";
import TaskCommentsController from "../controllers/task-comments-controller";
import { addAttachmentLinks, isProjectCommentAttachmentKey, signAttachment } from "../shared/attachment-links";

const TEAM = "0b8f4c1e-1111-4111-8111-111111111111";
const PROJECT = "0b8f4c1e-2222-4222-8222-222222222222";
const OWN_KEY = `secure/${TEAM}/${PROJECT}/comments/a.pdf`;

const response = () => {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  mockSign.mockClear();
});

describe("attachment links", () => {
  it("replaces the storage key with a signed link", async () => {
    const attachments = [{ id: "1", name: "a.png", key: "k/1.png" }, { id: "2", name: "b.png", key: null }];
    await addAttachmentLinks(attachments);
    expect(attachments).toEqual([{ id: "1", name: "a.png", url: "signed:k/1.png" }, { id: "2", name: "b.png", url: null }]);
    await expect(addAttachmentLinks(undefined)).resolves.toBeUndefined();
  });

  it("gives the same link again for two hours, then a new one", async () => {
    await signAttachment("k/reuse.png", "a.png");
    await signAttachment("k/reuse.png", "a.png");
    expect(mockSign).toHaveBeenCalledTimes(1);
    expect(mockSign).toHaveBeenLastCalledWith("k/reuse.png", "a.png", 12 * 3600);
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 3600 * 1000 + 1);
    await signAttachment("k/reuse.png", "a.png");
    now.mockRestore();
    expect(mockSign).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed link", async () => {
    mockSign.mockResolvedValueOnce(null);
    await expect(signAttachment("k/failed.png", "a.png")).resolves.toBeNull();
    await expect(signAttachment("k/failed.png", "a.png")).resolves.toBe("signed:k/failed.png");
  });
});

describe("project update attachment keys", () => {
  it("accepts only a key of this project", () => {
    const own = (key: unknown) => isProjectCommentAttachmentKey(key, TEAM, PROJECT);
    expect(own(OWN_KEY)).toBe(true);
    expect(own(`secure/${TEAM}/${PROJECT.toUpperCase()}/comments/a.pdf`)).toBe(true);
    for (const key of [
      `secure/${TEAM}/other/comments/a.pdf`,
      `secure/other/${PROJECT}/comments/a.pdf`,
      `secure/${TEAM}/${PROJECT}/a.pdf`,
      `secure/${TEAM}/${PROJECT}/comments/../a.pdf`,
      `secure/${TEAM}/${PROJECT}/comments/..`,
      `prod/organizations/${TEAM}/client-portal/payment-proofs/c/a.pdf`,
      "",
      undefined,
      { toString: () => OWN_KEY },
    ]) expect(own(key)).toBe(false);
  });

  it("refuses to post a message with another file, before anything is saved", async () => {
    const res = response();
    await ProjectCommentsController.create(
      {
        user: { id: "u", team_id: TEAM },
        body: { project_id: PROJECT, content: "Hi", attachments: [{ name: "x", key: `secure/${TEAM}/other/comments/a.pdf` }] },
      } as any,
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("does not open an older attachment that names another file", async () => {
    const attachment = (key: string) => ({ id: key, name: "a.pdf", key, team_id: TEAM, project_id: PROJECT });
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: "c", content: "", mentions: [], created_by: "u", attachments: [attachment(OWN_KEY), attachment("secure/x/y/z.pdf")] }],
    });
    const res = response();
    await ProjectCommentsController.getByProjectId({ params: { id: PROJECT }, user: { id: "u", team_id: TEAM }, query: {} } as any, res);
    const [comment] = res.send.mock.calls[0][0].body;
    expect(comment.attachments.map((item: any) => item.url)).toEqual([`signed:${OWN_KEY}`, null]);
    expect(comment.attachments[0]).not.toHaveProperty("key");
  });
});

describe("task attachments", () => {
  it("lists a task's attachments with signed links", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: "1", name: "a.png", size: 10, type: "png", key: "k/task.png" }] });
    const res = response();
    await AttachmentController.get({ params: { id: "task" } } as any, res);
    expect(res.send.mock.calls[0][0].body[0]).toMatchObject({ url: "signed:k/task.png" });
  });

  it("returns the comments of the comment's own task after a reaction, whatever task was asked for", async () => {
    mockQuery.mockImplementation(async (sql: string) =>
      /SELECT t\.id, t\.project_id/.test(sql) ? { rows: [{ id: "own-task", project_id: "p" }] } : { rows: [{}], rowCount: 1 }
    );
    const comments = jest.spyOn(TaskCommentsController as any, "getTaskComments").mockResolvedValue({ rows: [] });
    jest.spyOn(TaskCommentsController as any, "checkIfAlreadyExists").mockResolvedValue("like");
    const res = response();
    await TaskCommentsController.updateReaction(
      { params: { id: "c" }, query: { reaction_type: "like", task_id: "other-task" }, user: { id: "u" }, body: {} } as any,
      res
    );
    expect(comments.mock.calls).toEqual([["own-task"]]);
    jest.restoreAllMocks();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("lists comments with signed links, and nothing for a deleted comment", async () => {
    const attachments = () => [{ id: "1", name: "a.png", size: 10, type: "png", key: "k/comment.png" }];
    mockQuery.mockResolvedValueOnce({
      rows: [
        { id: "c1", content: "Hi", mentions: [], attachments: attachments() },
        { id: "c2", content: "Hi", mentions: [], attachments: attachments(), is_deleted: true },
      ],
    });
    const res = response();
    await TaskCommentsController.getByTaskId({ params: { id: "task" } } as any, res);
    const [kept, deleted] = res.send.mock.calls[0][0].body;
    expect(kept.attachments[0].url).toBe("signed:k/comment.png");
    expect(deleted.attachments).toEqual([]);
  });
});
