import { getKey, getRootDir, getTaskAttachmentKey } from "../shared/storage";

describe("storage root folder", () => {
  const original = { ...process.env };
  afterEach(() => { process.env = { ...original }; });

  it("uses STORAGE_ROOT_DIR over the environment default", () => {
    process.env.NODE_ENV = "production";
    process.env.STORAGE_ROOT_DIR = "local-server";
    expect(getRootDir()).toBe("local-server");
    expect(getKey("t", "p", "a", "png")).toBe("local-server/t/p/a.png");
    expect(getTaskAttachmentKey("t", "p", "task", "c", "a", "png")).toBe("local-server/t/p/task/c/a.png");
  });

  it("keeps the environment default when it is blank", () => {
    process.env.NODE_ENV = "production";
    process.env.STORAGE_ROOT_DIR = "  ";
    expect(getRootDir()).toBe("secure");
  });
});
