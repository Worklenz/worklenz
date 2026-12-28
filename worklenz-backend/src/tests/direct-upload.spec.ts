import fs from "fs";
import os from "os";
import path from "path";

const KEY = "secure/team-1/projects/project-1/files/file-1.pdf";
const MAX = 100;

describe("direct uploads", () => {
  let root: string;
  let storage: typeof import("../shared/storage");
  const file = (key: string) => path.join(root, "storage", key);
  const put = (key: string, content: string) => {
    fs.mkdirSync(path.dirname(file(key)), { recursive: true });
    fs.writeFileSync(file(key), content);
  };
  const read = (key: string) => (fs.existsSync(file(key)) ? fs.readFileSync(file(key), "utf8") : null);
  const settled = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    expect(check()).toBe(true);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "direct-upload-"));
    jest.spyOn(process, "cwd").mockReturnValue(root);
    jest.resetModules();
    jest.doMock("../shared/constants", () => ({ ...jest.requireActual("../shared/constants"), STORAGE_PROVIDER: "local" }));
    storage = require("../shared/storage");
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.dontMock("../shared/constants");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("moves the upload to the final key when it is confirmed", async () => {
    const pending = storage.getPendingUploadKey(KEY);
    expect(pending).not.toBe(KEY);
    put(pending, "report");
    await expect(storage.finishDirectUpload(KEY, MAX)).resolves.toBe(6);
    expect(read(KEY)).toBe("report");
    await settled(() => read(pending) === null);
  });

  it("does not let the link replace the file afterwards, not even by confirming again", async () => {
    const pending = storage.getPendingUploadKey(KEY);
    put(pending, "report");
    await storage.finishDirectUpload(KEY, MAX);
    await settled(() => read(pending) === null);

    put(pending, "something else");
    expect(read(KEY)).toBe("report");
    await expect(storage.finishDirectUpload(KEY, MAX)).resolves.toBe(6);
    expect(read(KEY)).toBe("report");
  });

  it("says when nothing was uploaded", async () => {
    await expect(storage.finishDirectUpload(KEY, MAX)).resolves.toBeNull();
  });

  it("removes an upload that is too large without making it available", async () => {
    const pending = storage.getPendingUploadKey(KEY);
    put(pending, "x".repeat(MAX + 1));
    await expect(storage.finishDirectUpload(KEY, MAX)).resolves.toBe(MAX + 1);
    expect(read(KEY)).toBeNull();
    await settled(() => read(pending) === null);
  });

  it("keeps a private address for the upload before it is confirmed", () => {
    const { blockPrivateFiles } = require("../shared/private-portal-files");
    const status = jest.fn().mockReturnValue({ end: jest.fn() });
    const next = jest.fn();
    blockPrivateFiles({ path: `/${storage.getPendingUploadKey(KEY)}` } as any, { status } as any, next);
    expect(status).toHaveBeenCalledWith(404);
    expect(next).not.toHaveBeenCalled();
  });

  it("removes an unconfirmed upload from both places", async () => {
    put(storage.getPendingUploadKey(KEY), "a");
    put(KEY, "b");
    await storage.deleteUnconfirmedUpload(KEY);
    expect(read(storage.getPendingUploadKey(KEY))).toBeNull();
    expect(read(KEY)).toBeNull();
  });
});
