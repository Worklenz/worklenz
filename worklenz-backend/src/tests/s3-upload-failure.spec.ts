import { s3Client } from "../shared/s3-client";
import { uploadBase64 } from "../shared/s3";

jest.mock("../shared/s3-client", () => ({
  s3Client: {
    send: jest.fn(),
  },
  presignS3Client: {
    send: jest.fn(),
  },
}));

describe("S3 base64 uploads", () => {
  it("returns null when the S3 put operation fails", async () => {
    (s3Client.send as jest.Mock).mockRejectedValue(new Error("S3 unavailable"));

    await expect(uploadBase64("data:image/png;base64,Zm9v", "task/comment/file.png")).resolves.toBeNull();
  });
});
