import fs from "fs";
import os from "os";
import path from "path";

const KEY = "secure/team-1/projects/project-1/files/file-1.pdf";
const MAX = 100;

describe("direct uploads", () => {
  let root: string;
  let storage: typeof import("../shared/storage");
  let locks: Set<string>;
  // A connection that can take the lock of a file, like PostgreSQL: one at a time, until the transaction ends.
  const connection = () => {
    let held: string | null = null;
    return {
      release: jest.fn(),
      query: async (sql: string, params?: string[]) => {
        if (sql === "ROLLBACK" && held) locks.delete(held);
        if (!params) return { rows: [] };
        const locked = !locks.has(params[0]);
        if (locked) locks.add((held = params[0]));
        return { rows: [{ locked }] };
      },
    };
  };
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
    locks = new Set();
    jest.doMock("../config/db", () => ({ __esModule: true, default: { pool: { connect: async () => connection() } } }));
    storage = require("../shared/storage");
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.dontMock("../shared/constants");
    jest.dontMock("../config/db");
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

  it("lets one of two confirmations at the same time through", async () => {
    put(storage.getPendingUploadKey(KEY), "report");
    const results = await Promise.allSettled([storage.finishDirectUpload(KEY, MAX), storage.finishDirectUpload(KEY, MAX)]);
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(read(KEY)).toBe("report");
    // The lock is gone again.
    await expect(storage.finishDirectUpload(KEY, MAX)).resolves.toBe(6);
  });

  it("removes a file that is too large at its final place", async () => {
    put(KEY, "x".repeat(MAX + 1));
    await expect(storage.finishDirectUpload(KEY, MAX)).resolves.toBe(MAX + 1);
    expect(read(KEY)).toBeNull();
  });

  it("does not take a file for missing when the storage does not answer", async () => {
    put(KEY, "report");
    put(storage.getPendingUploadKey(KEY), "something else");
    jest.spyOn(fs.promises, "stat").mockRejectedValueOnce(Object.assign(new Error("I/O error"), { code: "EIO" }));
    await expect(storage.finishDirectUpload(KEY, MAX)).rejects.toThrow("I/O error");
    expect(read(KEY)).toBe("report");
  });

  it("keeps the final file when the pending one cannot be deleted", async () => {
    put(KEY, "report");
    put(storage.getPendingUploadKey(KEY), "report");
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(fs.promises, "unlink").mockRejectedValueOnce(Object.assign(new Error("Busy"), { code: "EBUSY" }));
    await expect(storage.deleteUnconfirmedUpload(KEY)).resolves.toBe(false);
    expect(read(KEY)).toBe("report");
  });

  it("fails when an upload that is too large cannot be deleted, so its record stays", async () => {
    put(storage.getPendingUploadKey(KEY), "x".repeat(MAX + 1));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(fs.promises, "unlink").mockRejectedValueOnce(Object.assign(new Error("Busy"), { code: "EBUSY" }));
    await expect(storage.finishDirectUpload(KEY, MAX)).rejects.toThrow("Could not delete");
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
