import {
  EMAIL_VERIFICATION_TTL_MS,
  buildEmailVerificationUrl,
  createEmailVerificationToken,
  readEmailVerificationToken,
} from "../shared/email-verification";
import { isEmailVerificationEnabled } from "../shared/registration-context";

const original = process.env.EMAIL_VERIFICATION_ENABLED;
afterEach(() => {
  if (original === undefined) delete process.env.EMAIL_VERIFICATION_ENABLED;
  else process.env.EMAIL_VERIFICATION_ENABLED = original;
});

describe("email verification token", () => {
  const now = 1_700_000_000_000;

  it("round-trips and normalises the email", () => {
    const token = createEmailVerificationToken("user-1", " Jane@Acme.com ", now);
    expect(readEmailVerificationToken(token, now + 1000)).toEqual({ userId: "user-1", email: "jane@acme.com" });
  });

  it("expires after the TTL", () => {
    const token = createEmailVerificationToken("user-1", "a@b.com", now);
    expect(readEmailVerificationToken(token, now + EMAIL_VERIFICATION_TTL_MS + 1)).toBeNull();
    expect(readEmailVerificationToken(token, now + EMAIL_VERIFICATION_TTL_MS - 1)).not.toBeNull();
  });

  it("rejects a tampered payload or signature", () => {
    const [payload, signature] = createEmailVerificationToken("user-1", "a@b.com", now).split(".");
    const forged = Buffer.from(JSON.stringify(["user-2", "a@b.com", now + 10_000])).toString("base64url");
    expect(readEmailVerificationToken(`${forged}.${signature}`, now)).toBeNull();
    expect(readEmailVerificationToken(`${payload}.${signature}x`, now)).toBeNull();
    expect(readEmailVerificationToken(payload, now)).toBeNull();
  });

  it.each([undefined, null, 42, "", "a.b.c", "not-a-token"])("rejects %p", value => {
    expect(readEmailVerificationToken(value, now)).toBeNull();
  });

  it("builds an absolute link to the confirmation page", () => {
    process.env.FRONTEND_URL = "app.example.com/";
    expect(buildEmailVerificationUrl("a.b")).toBe("https://app.example.com/auth/email-verified?token=a.b");
  });
});

describe("isEmailVerificationEnabled", () => {
  it("is off by default and on only for true", () => {
    delete process.env.EMAIL_VERIFICATION_ENABLED;
    expect(isEmailVerificationEnabled()).toBe(false);
    process.env.EMAIL_VERIFICATION_ENABLED = " TRUE ";
    expect(isEmailVerificationEnabled()).toBe(true);
  });
});
