jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));

import db from "../config/db";
import {
  checkDomainClaimable,
  createDomainChallengeToken,
  dnsChallengeRecord,
  emailDomain,
  normalizeDomain,
} from "../shared/domain-verification";

const query = db.query as jest.Mock;

describe("normalizeDomain", () => {
  it.each([
    ["Acme.com", "acme.com"],
    [" @acme.com. ", "acme.com"],
    ["mail.acme.co.uk", "mail.acme.co.uk"],
    ["bücher.de", "xn--bcher-kva.de"],
  ])("normalizes %p", (input, expected) => {
    expect(normalizeDomain(input)).toBe(expected);
  });

  it.each([undefined, 42, "", "acme", "ac me.com", "http://acme.com", "a@acme.com", "-bad.com", "192.168.0.1", "a..com"])(
    "rejects %p",
    input => {
      expect(normalizeDomain(input)).toBeNull();
    },
  );
});

describe("emailDomain", () => {
  it("uses the part after the last @", () => {
    expect(emailDomain("Jane@Acme.com")).toBe("acme.com");
    expect(emailDomain("a@b@acme.com")).toBe("acme.com");
  });
  it.each([null, "no-at-sign", "@acme.com", "x@"])("returns null for %p", value => {
    expect(emailDomain(value)).toBeNull();
  });
});

describe("checkDomainClaimable", () => {
  beforeEach(() => query.mockReset());

  it("refuses public mailbox providers", async () => {
    query.mockResolvedValue({ rowCount: 1 });
    expect(await checkDomainClaimable("gmail.com")).toEqual({ ok: false, reason: "PUBLIC_PROVIDER" });
  });

  it("refuses public suffixes without touching the database", async () => {
    expect(await checkDomainClaimable("co.uk")).toEqual({ ok: false, reason: "PUBLIC_SUFFIX" });
    expect(query).not.toHaveBeenCalled();
  });

  it("allows an ordinary company domain", async () => {
    query.mockResolvedValue({ rowCount: 0 });
    expect(await checkDomainClaimable("acme.com")).toEqual({ ok: true });
  });
});

describe("challenge", () => {
  it("creates unique 128-bit hex tokens", () => {
    const a = createDomainChallengeToken();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(createDomainChallengeToken()).not.toBe(a);
  });

  it("publishes under a dedicated label", () => {
    expect(dnsChallengeRecord("acme.com", "abc")).toEqual({
      name: "_worklenz-challenge.acme.com",
      type: "TXT",
      value: "worklenz-verification=abc",
    });
  });
});
