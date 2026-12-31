jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn() },
}));

jest.mock("../shared/storage", () => ({
  __esModule: true,
  createPresignedUploadUrl: jest.fn(),
  createPresignedUrlWithClient: jest.fn(),
  deleteObject: jest.fn(),
  finishDirectUpload: jest.fn().mockResolvedValue(10),
  getKey: jest.fn(),
  getObjectSize: jest.fn(),
  getProjectFileStorageKey: jest.fn(() => "storage-key"),
  objectExists: jest.fn(),
  uploadBuffer: jest.fn().mockResolvedValue("https://storage/file"),
}));

jest.mock("../shared/private-portal-files", () => ({
  __esModule: true,
  PORTAL_LINK_SECONDS: { staff: 60 },
  signPortalFile: jest.fn().mockResolvedValue(null),
}));

jest.mock("../shared/io", () => ({ __esModule: true, IO: { getInstance: jest.fn() } }));
jest.mock("../services/audit-log.service", () => ({
  __esModule: true,
  actorFromSessionUser: jest.fn(() => ({ userId: "u1", name: "User" })),
  logAuditEvent: jest.fn(),
}));

import db from "../config/db";
import ProjectFilesController from "../controllers/project-files-controller";
import { IO } from "../shared/io";
import { logAuditEvent } from "../services/audit-log.service";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedDb = db as jest.Mocked<typeof db>;
const emit = jest.fn();
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("ProjectFilesController upload notifications", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (IO.getInstance as jest.Mock).mockReturnValue({
      in: () => ({ fetchSockets: async () => [] }),
      to: () => ({ emit }),
    });
  });

  const expectEmitAndAudit = () => {
    expect(emit).toHaveBeenCalledWith("PROJECT_FILES_UPDATED", { project_id: "p1" });
    expect(logAuditEvent).toHaveBeenCalledTimes(1);
  };

  const uploadRequest = () => {
    const req = createMockRequest({ params: { projectId: "p1" } });
    Object.assign(req, {
      file: { buffer: Buffer.from("x"), mimetype: "image/png", size: 1 },
      projectFileMeta: { cleanFileName: "a.png", extension: "png" },
    });
    return req;
  };

  it("upload emits PROJECT_FILES_UPDATED and writes the audit event", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([{ team_id: "team-123", organization_id: "org-1" }]))
      .mockResolvedValueOnce(createQueryResult([{ id: "f1", name: "a.png" }]))
      .mockResolvedValueOnce(createQueryResult([{ name: "User" }]));
    const res = createMockResponse();

    await ProjectFilesController.upload(uploadRequest(), res);
    await flush();

    expect(res.status).toHaveBeenCalledWith(200);
    expectEmitAndAudit();
  });

  it("upload still succeeds when the uploader name lookup fails after the insert", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([{ team_id: "team-123", organization_id: "org-1" }]))
      .mockResolvedValueOnce(createQueryResult([{ id: "f1", name: "a.png" }]))
      .mockRejectedValueOnce(new Error("connection lost"));
    const res = createMockResponse();

    await ProjectFilesController.upload(uploadRequest(), res);
    await flush();

    expect(res.status).toHaveBeenCalledWith(200);
    expectEmitAndAudit();
  });

  it("confirm emits PROJECT_FILES_UPDATED and only confirms team-side uploads", async () => {
    mockedDb.query
      .mockResolvedValueOnce(createQueryResult([{
        id: "f1", type: "png", project_id: "p1", team_id: "team-123",
        organization_id: "org-1", created_at: new Date().toISOString(),
      }]))
      .mockResolvedValueOnce(createQueryResult([{ id: "f1", name: "a.png" }]));
    const req = createMockRequest({ params: { projectId: "p1" }, body: { file_id: "f1" } });
    const res = createMockResponse();

    await ProjectFilesController.confirm(req, res);
    await flush();

    expect(mockedDb.query.mock.calls[0][0]).toContain("pf.uploaded_by_side = 'team'");
    expect(res.status).toHaveBeenCalledWith(200);
    expectEmitAndAudit();
  });
});
