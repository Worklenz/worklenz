jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/email", () => ({
  __esModule: true,
  sendEmail: jest.fn(),
  sendEmailEnhanced: jest.fn(),
  EmailRequest: jest.fn(),
}));
jest.mock("../cron_jobs/helpers", () => ({
  __esModule: true,
  getClientPortalBaseUrl: () => "https://portal.test",
}));
jest.mock("../shared/storage", () => ({
  createPendingUploadUrl: jest.fn(async () => "https://storage.test/put"),
  createPresignedUrlWithClient: jest.fn(async () => "https://storage.test/signed"),
  getProjectFileStorageKey: (t: string, p: string, f: string, e: string) => `${t}/${p}/${f}.${e}`,
  finishDirectUpload: jest.fn(),
  deleteObject: jest.fn(),
  getKey: jest.fn(),
  objectExists: jest.fn(),
}));
jest.mock("../services/client-portal-v2/files.service", () => {
  const actual = jest.requireActual("../services/client-portal-v2/files.service");
  return {
    ...actual,
    resolveVersionObject: jest.fn(),
  };
});
jest.mock("../services/client-portal-v2/project-core", () => ({
  getProjectRef: jest.fn(async () => ({ id: "project-1", name: "Site", clientId: "client-1", clientName: "Brandbase" })),
  holdProjectClient: jest.fn(),
}));
jest.mock("../services/client-portal-v2/audit.service", () => ({
  recordAuditEvent: jest.fn(),
  recordAuditEventSafely: jest.fn(async () => undefined),
}));
jest.mock("../services/client-portal-v2/notify.service", () => ({
  notifyStaff: jest.fn(),
  notifyClientUsers: jest.fn(),
  getStaffRecipients: jest.fn(async () => []),
}));

import db from "../config/db";
import { createPresignedUrlWithClient } from "../shared/storage";
import { resolveVersionObject } from "../services/client-portal-v2/files.service";
import { accessClientFile, CLIENT_DOWNLOAD_TTL_SECONDS } from "../services/client-portal-v2/client-write.service";
import type { ClientSubject } from "../services/client-portal-v2/subject";
import { createQueryResult } from "./utils/db-mock";

const mockedQuery = db.query as jest.Mock;
const mockedPresign = createPresignedUrlWithClient as jest.Mock;
const mockedResolve = resolveVersionObject as jest.Mock;

const FILE = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

const subject: ClientSubject = {
  contactId: "alex",
  clientId: "client-1",
  teamId: "team-1",
  role: "admin",
  name: "Alex Chen",
  email: "alex@brandbase.com",
  clientUserId: "login-1",
  canApprove: true,
  seesBilling: true,
};

const arrangeFile = (key: string, name: string) => {
  mockedQuery.mockImplementation(async (sql: string) => {
    const text = String(sql);
    if (/FROM project_files pf\s+WHERE pf\.id = \$1/.test(text)) {
      return createQueryResult([{ id: FILE, project_id: PROJECT, current_version: 1, first_shared_version: 1 }]);
    }
    if (/FROM projects p\s+JOIN project_client_settings/.test(text)) {
      return createQueryResult([{ id: PROJECT }]);
    }
    return createQueryResult([]);
  });
  mockedResolve.mockResolvedValue({ key, name, version: 1, projectId: PROJECT });
};

beforeEach(() => {
  mockedQuery.mockReset();
  mockedPresign.mockClear();
  mockedResolve.mockReset();
});

describe("accessClientFile inline disposition allow-list", () => {
  it.each([
    ["team-1/project-1/f1.pdf", "Report.pdf"],
    ["team-1/project-1/f2.png", "photo.png"],
    ["team-1/project-1/f3.jpg", "photo.jpg"],
    ["team-1/project-1/f4.jpeg", "photo.jpeg"],
    ["team-1/project-1/f5.gif", "anim.gif"],
    ["team-1/project-1/f6.webp", "hero.webp"],
    ["team-1/project-1/f7.mp4", "demo.mp4"],
    ["team-1/project-1/f8.webm", "demo.webm"],
    ["team-1/project-1/f9.mp3", "voice.mp3"],
    ["team-1/project-1/f10.wav", "clip.wav"],
    ["team-1/project-1/f11.txt", "notes.txt"],
    ["team-1/project-1/f12.PDF", "REPORT.PDF"],
  ])("requests inline disposition for safe preview type %s", async (key, name) => {
    arrangeFile(key, name);
    await accessClientFile(subject, { fileId: FILE, action: "preview" });
    expect(mockedPresign).toHaveBeenCalledWith(key, name, CLIENT_DOWNLOAD_TTL_SECONDS, true);
  });

  it.each([
    ["team-1/project-1/f1.svg", "logo.svg"],
    ["team-1/project-1/f2.html", "page.html"],
    ["team-1/project-1/f3.htm", "page.htm"],
    ["team-1/project-1/f4.xml", "feed.xml"],
    ["team-1/project-1/f5.fig", "Homepage Wireframe.fig"],
    ["team-1/project-1/f6.docx", "brief.docx"],
    ["team-1/project-1/f7", "noext"],
  ])("forces attachment disposition for unsafe or unknown preview type %s", async (key, name) => {
    arrangeFile(key, name);
    await accessClientFile(subject, { fileId: FILE, action: "preview" });
    expect(mockedPresign).toHaveBeenCalledWith(key, name, CLIENT_DOWNLOAD_TTL_SECONDS, false);
  });

  it("bases the inline decision on the storage key extension rather than the display name", async () => {
    arrangeFile("team-1/project-1/f1.html", "innocent.pdf");
    await accessClientFile(subject, { fileId: FILE, action: "preview" });
    expect(mockedPresign).toHaveBeenCalledWith("team-1/project-1/f1.html", "innocent.pdf", CLIENT_DOWNLOAD_TTL_SECONDS, false);
  });

  it.each([
    ["team-1/project-1/f1.pdf", "Report.pdf"],
    ["team-1/project-1/f2.png", "photo.png"],
    ["team-1/project-1/f3.svg", "logo.svg"],
    ["team-1/project-1/f4.html", "page.html"],
  ])("always keeps download as attachment for %s", async (key, name) => {
    arrangeFile(key, name);
    await accessClientFile(subject, { fileId: FILE, action: "download" });
    expect(mockedPresign).toHaveBeenCalledWith(key, name, CLIENT_DOWNLOAD_TTL_SECONDS, false);
  });
});
