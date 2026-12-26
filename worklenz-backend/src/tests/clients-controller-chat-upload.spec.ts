jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/storage", () => ({
  __esModule: true,
  uploadBase64: jest.fn(async () => "https://files.test/key"),
  deleteObject: jest.fn(),
  getClientPortalStorageKey: jest.fn(() => "key"),
}));
jest.mock("../shared/private-portal-files", () => ({
  __esModule: true,
  PORTAL_LINK_SECONDS: { client: 60, staff: 3600 },
  signPortalFile: jest.fn(),
}));

import ClientsController from "../controllers/clients-controller";
import { signPortalFile } from "../shared/private-portal-files";
import { deleteObject } from "../shared/storage";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

describe("ClientsController.uploadPortalChatFile", () => {
  const upload = async (link: string | null) => {
    (signPortalFile as jest.Mock).mockResolvedValueOnce(link);
    const res = createMockResponse();
    const body = { fileName: "a.png", fileType: "image/png", fileData: "data:image/png;base64,AA==", clientId: "client-1" };
    await ClientsController.uploadPortalChatFile(createMockRequest({ body }) as any, res as any);
    return res;
  };

  it("returns a signed link to the file", async () => {
    const res = await upload("https://signed.test/key");
    expect(res.body.body).toEqual({ url: "https://signed.test/key", fileName: "a.png" });
  });

  it("reports a failure and removes the file when no link can be made", async () => {
    const res = await upload(null);
    expect(res.statusCode).toBe(500);
    expect(res.body.done).toBe(false);
    expect(deleteObject).toHaveBeenCalledWith("key");
  });
});
