import { once } from "events";
import express from "express";
import http from "http";
import type { Server } from "http";
import type { AddressInfo } from "net";

process.env.STORAGE_PROVIDER = "local";
process.env.STORAGE_LOCAL_URL = "";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";

// Loaded after the environment is set: the storage provider is chosen on import.
/* eslint-disable @typescript-eslint/no-var-requires */
const files: typeof import("../shared/private-portal-files") = require("../shared/private-portal-files");
const storage: typeof import("../shared/storage") = require("../shared/storage");

const PROOF = "prod/organizations/team-1/client-portal/payment-proofs/client-1/client_1_a.pdf";
const url = (key: string) => `/storage/${key}`;

describe("openablePortalUrl", () => {
  const open = (value: string | null, owners = ["client-1", "invoice-1"], teamId = "team-1") =>
    files.openablePortalUrl(value, { teamId, owners, expiresInSeconds: 60 });

  /** The file a signed link opens, or null when the link is refused. */
  const verify = (link: string) => {
    const parsed = new URL(link, "https://x.test");
    const key = decodeURIComponent(parsed.pathname.replace("/storage-dl/", ""));
    return storage.verifyLocalSignedUrl(key, Object.fromEntries(parsed.searchParams));
  };

  it("turns a private file's address into a working link that shows it", async () => {
    const link = (await open(url(PROOF))) as string;
    expect(link).toMatch(/^\/storage-dl\//);
    expect(verify(link)).toMatchObject({ inline: true, name: "client_1_a.pdf" });
  });

  it("makes a link that stops working", async () => {
    const link = (await open(url(PROOF))) as string;
    const later = Date.now() + 61_000;
    const now = jest.spyOn(Date, "now").mockReturnValue(later);
    expect(verify(link)).toBeNull();
    now.mockRestore();
  });

  it("downloads a file that could run script", async () => {
    const link = (await open(url(PROOF.replace(".pdf", ".html")))) as string;
    expect(verify(link)).toMatchObject({ inline: false });
  });

  it.each([
    ["another team's", ["client-1"], "team-2"],
    ["another client's", ["client-2", "invoice-2"], "team-1"],
    ["no known owner's", [], "team-1"],
  ])("gives nothing for %s file", async (_label, owners, teamId) => {
    await expect(open(url(PROOF), owners, teamId)).resolves.toBeNull();
  });

  it.each(["TXN-1042", "https://bank.example/receipt/1", "/storage/avatars/prod/u.png", "/storage/a/../b"])(
    "returns %s as it is",
    async value => {
      await expect(open(value)).resolves.toBe(value);
    }
  );

  it("gives no link instead of failing when signing fails", async () => {
    const failing = jest.spyOn(storage, "createPresignedUrlWithClient").mockRejectedValueOnce(new Error("no region"));
    await expect(open(url(PROOF))).resolves.toBeNull();
    failing.mockRestore();
  });

  it("still opens files stored before the server moved to https, but not another host's", async () => {
    const base = jest.spyOn(storage, "getPublicUrl").mockReturnValue("https://files.test/");
    await expect(open(`http://files.test/${PROOF}`)).resolves.toMatch(/^\/storage-dl\//);
    await expect(open(`http://other.test/${PROOF}`)).resolves.toBe(`http://other.test/${PROOF}`);
    base.mockRestore();
  });

  it("handles an invoice without a proof", async () => {
    await expect(open(null)).resolves.toBeNull();
  });
});

describe("blockPrivateFiles", () => {
  let server: Server;

  beforeAll(async () => {
    const app = express();
    app.use("/storage", files.blockPrivateFiles, (_req, res) => res.send("file"));
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
  });

  afterAll(() => new Promise(resolve => server.close(resolve)));

  // Not fetch: it would tidy the path before sending it.
  const status = (path: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path }, res => {
          res.resume();
          resolve(res.statusCode);
        })
        .on("error", reject);
    });

  it.each([
    url(PROOF),
    url(PROOF).replace("payment-proofs", "payment%2Dproofs"),
    url(PROOF).replace("/client-portal/", "/client-portal//"),
    url(PROOF).replace("/client-portal/", "/x/../client-portal/"),
    url(PROOF).replace("/client-portal/", "/x/%2e%2e/client-portal/"),
    url(PROOF).replace("/client-portal/", "%2fclient-portal%2f"),
    url(PROOF).replace("/client-portal/", "%5cclient-portal%5c"),
    url(PROOF).replace("payment-proofs", "Payment-Proofs"),
    ...["request-attachments", "ticket-attachments", "chat-files", "documents", "general"].map(purpose =>
      url(PROOF).replace("payment-proofs", purpose)
    ),
    "/storage/secure/team-1/projects/project-1/files/file-1.pdf",
    "/storage/secure/team-1/projects/project-1/task-exports/job-1.zip",
    "/storage/secure/organizations/team-1/audit-log-exports/job-1.csv",
    "/storage/secure/0b8f4c1e-1111-4111-8111-111111111111/project-1/task-attachment.png",
    "/storage/secure/0B8F4C1E-1111-4111-8111-111111111111/project-1/task-1/comment-1/a.png",
    "/storage/secure/0b8f4c1e-1111-4111-8111-111111111111/project-1/comments/a.pdf",
  ])("refuses %s", async path => {
    await expect(status(path)).resolves.toBe(404);
  });

  it("refuses an address that cannot be read", async () => {
    await expect(status("/storage/%E0%A4%A")).resolves.toBe(400);
  });

  it.each([
    "/storage/avatars/prod/user.png",
    "/storage/avatars/secure/0b8f4c1e-1111-4111-8111-111111111111.png",
    "/storage/client-portal-logos/prod/team.png",
    "/storage/organization-logos/secure/0b8f4c1e-1111-4111-8111-111111111111.png",
    "/storage/prod/organizations/team-1/client-portal/service-images/a.png",
    "/storage/prod/organizations/team-1/client-portal/avatars/client-1/a.png",
  ])("still serves %s", async path => {
    await expect(status(path)).resolves.toBe(200);
  });
});
