jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/email", () => ({ sendEmailEnhanced: jest.fn() }));
jest.mock("../shared/jwt-secret", () => ({ getJwtSecret: () => "test-secret" }));

import db from "../config/db";
import { sendEmailEnhanced } from "../shared/email";
import { confirmEmailVerification, createEmailVerificationToken, sendEmailVerification } from "../shared/email-verification";

const query = db.query as jest.Mock;
const send = sendEmailEnhanced as jest.Mock;
const token = () => createEmailVerificationToken("u-1", "jane@acme.com");

beforeEach(() => {
  query.mockReset();
  send.mockReset();
});

describe("confirmEmailVerification", () => {
  it("verifies the signed-in account the link was sent for", async () => {
    query.mockResolvedValueOnce({ rowCount: 1 });
    expect(await confirmEmailVerification(token(), "u-1")).toBe("VERIFIED");
    expect(query.mock.calls[0][1]).toEqual(["u-1", "jane@acme.com"]);
  });

  it.each([
    ["nobody is signed in, e.g. a mail scanner", undefined, "SIGN_IN_REQUIRED"],
    ["someone else is signed in", "u-2", "WRONG_ACCOUNT"],
  ])("verifies nothing when %s", async (_label, userId, expected) => {
    expect(await confirmEmailVerification(token(), userId)).toBe(expected);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects a bad token before anything else", async () => {
    expect(await confirmEmailVerification("nope", "u-1")).toBe("INVALID");
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects a link for an address the account no longer has", async () => {
    query.mockResolvedValueOnce({ rowCount: 0 });
    expect(await confirmEmailVerification(token(), "u-1")).toBe("INVALID");
  });
});

describe("sendEmailVerification", () => {
  it("escapes the name and keeps the link out of the stored copy", async () => {
    send.mockResolvedValueOnce({ success: true });
    expect(await sendEmailVerification("u-1", "jane@acme.com", "<b>evil.com</b>")).toBe(true);
    const mail = send.mock.calls[0][0];
    expect(mail.html).toContain("/auth/email-verified?token=");
    expect(mail.html).not.toContain("evil.com"); // split so mail clients do not link it
    expect(mail.logHtml).not.toContain("token=");
  });

  it("reports a failed delivery", async () => {
    send.mockRejectedValueOnce(new Error("smtp"));
    expect(await sendEmailVerification("u-1", "jane@acme.com", "Jane")).toBe(false);
  });
});
