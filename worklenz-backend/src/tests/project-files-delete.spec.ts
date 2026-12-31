jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn() },
}));

jest.mock("../shared/storage", () => ({
  __esModule: true,
  createPresignedUploadUrl: jest.fn(),
  createPresignedUrlWithClient: jest.fn(),
  deleteObject: jest.fn(),
  getKey: jest.fn(),
  getObjectSize: jest.fn(),
  getProjectFileStorageKey: jest.fn(() => "storage-key"),
  objectExists: jest.fn(),
  uploadBuffer: jest.fn(),
}));

jest.mock("../shared/project-file-versions", () => ({
  __esModule: true,
  getAllReplacementObjectKeys: jest.fn().mockResolvedValue([]),
  getReplacementObjectKey: jest.fn(),
}));

import db from "../config/db";
import ProjectFilesController from "../controllers/project-files-controller";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;

describe("ProjectFilesController.delete", () => {
  beforeEach(() => jest.clearAllMocks());

  it("deletes using unaliased columns (no dangling table alias)", async () => {
    mockedDb.query.mockResolvedValueOnce(
      createQueryResult([{ id: "f1", team_id: "team-123", project_id: "p1", type: "png" }]),
    );
    const req = createMockRequest({ params: { projectId: "p1", fileId: "f1" } });
    const res = createMockResponse();

    await ProjectFilesController.delete(req, res);

    const [sql, params] = mockedDb.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/DELETE FROM project_files\s+WHERE id = \$1/);
    expect(sql).not.toMatch(/\bpf\./);
    expect(params).toEqual(["f1", "p1", "team-123"]);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("returns 404 when no row was deleted", async () => {
    mockedDb.query.mockResolvedValueOnce(createQueryResult([]));
    const req = createMockRequest({ params: { projectId: "p1", fileId: "nope" } });
    const res = createMockResponse();

    await ProjectFilesController.delete(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });
});
