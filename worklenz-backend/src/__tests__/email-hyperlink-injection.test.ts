import fs from "fs";
import path from "path";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn() }));
jest.mock("../services/security-policy.service", () => ({ __esModule: true, reserveInvitationEmail: jest.fn() }));
jest.mock("../shared/registration-invitation-token", () => ({
  __esModule: true,
  createRegistrationInvitationToken: () => "token-1",
}));
jest.mock("../shared/file-constants", () => ({ __esModule: true, default: { getEmailTemplate: jest.fn() } }));

import db from "../config/db";
import { generateInvitationEmailHTML } from "../controllers/client-portal/helpers";
import noLinksInNameValidator from "../middlewares/validators/no-links-in-name-validator";
import { sendEmail } from "../shared/email";
import { sendJoinTeamInvitation, sendRegisterAndJoinTeamInvitation } from "../shared/email-templates";
import { buildClientInvitationEmail, fillEmailTemplate, toEmailHtml, toEmailText } from "../shared/email-text";
import FileConstants from "../shared/file-constants";
import { containsLink } from "../shared/name-link-policy";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

const readTemplate = (name: string) =>
  fs.readFileSync(path.resolve(__dirname, "../../worklenz-email-templates", name), "utf8");
const visible = (value: string) => value.replace(/\u200B/g, "");

const LINKS = ["https://evil.com", "http://evil.com/login?a=b", "www.evil.com", "evil.com", "Verify at evil.co.uk now",
  "support@evil.com", "10.0.0.1", "evil。com"];
const HTML_LINK = "<a href=\"https://evil.com\">Reset password</a>";

describe("toEmailText / toEmailHtml", () => {
  it.each(LINKS)("breaks auto-linking of %s without changing what is read", value => {
    const text = toEmailText(value);
    expect(text).not.toMatch(/:\/\/|[.。](?!\u200B)\S/);
    expect(visible(text)).toBe(value);
  });

  it.each(["Acme Inc.", "Dr. Smith", "R&D", "Ceylon: Digital", "日本語"])("leaves %s untouched", value => {
    expect(toEmailText(value)).toBe(value);
  });

  it("drops markup, line breaks and bidi overrides", () => {
    expect(toEmailText(HTML_LINK)).toBe("Reset password");
    expect(toEmailText("Acme\r\nBcc: x\u202E")).toBe("Acme Bcc: x");
    expect(toEmailText(null)).toBe("");
  });

  it("encodes names once, whether they are stored raw or already escaped", () => {
    expect(toEmailHtml("R&D")).toBe("R&amp;D");
    expect(toEmailHtml("R&amp;D")).toBe("R&amp;D");
    expect(toEmailHtml("&lt;a href=\"x\"&gt;")).toBe("&lt;a href=&quot;x&quot;&gt;");
  });
});

describe("fillEmailTemplate", () => {
  it("does not expand placeholders or replacement patterns found in values", () => {
    expect(fillEmailTemplate("[A] [B] [C]", { A: "[B] $&", B: "b" })).toBe("[B] $& b [C]");
  });
});

describe("invitation emails", () => {
  const sent = () => (sendEmail as jest.Mock).mock.calls[0][0] as { subject: string; html: string };

  beforeEach(() => {
    jest.clearAllMocks();
    (db.query as jest.Mock).mockResolvedValue({ rows: [{ id: "inv-1", logo_url: null }], rowCount: 1 });
  });

  it("neutralises names for existing users", async () => {
    (FileConstants.getEmailTemplate as jest.Mock).mockReturnValue(readTemplate("team-invitation.html"));
    await sendJoinTeamInvitation("www.evil.com", "https://evil.com", "team-1", HTML_LINK, "a@b.com", "user-1");
    const { subject, html } = sent();
    expect(subject + html).not.toContain("evil.com");
    expect(visible(subject)).toBe("www.evil.com has invited you to work with https://evil.com in Worklenz");
    expect(html).not.toMatch(/\[(VAR_|PROJECT_ID)/);
  });

  it("neutralises names for new users and URL-encodes link parameters", async () => {
    (FileConstants.getEmailTemplate as jest.Mock)
      .mockReturnValue(readTemplate("unregistered-team-invitation-notification.html"));
    await sendRegisterAndJoinTeamInvitation("Ann", "Bo\" & Co", "https://evil.com", "team-1", "tm-1", "a+b@c.com");
    const { subject, html } = sent();
    expect(subject + html).not.toContain("evil.com");
    expect(html).toContain("email=a%2Bb%40c.com&user=tm-1&team=team-1&name=Bo%22%20%26%20Co&project=\"");
    expect(html).not.toMatch(/\[(VAR_|PROJECT_ID)/);
  });

  it("escapes every name in client portal invitations", () => {
    const { subject, html } = buildClientInvitationEmail(readTemplate("client-invitation.html"), {
      clientName: HTML_LINK, clientEmail: "a@b.com", companyName: HTML_LINK, clientPhone: HTML_LINK,
      teamName: `${HTML_LINK} https://evil.com`, portalLink: "https://portal.test/invite?token=t",
    });
    expect(subject + html).not.toContain("evil.com");
    expect(html).toContain("href=\"https://portal.test/invite?token=t\"");
    expect(html).not.toContain("[VAR_");
  });

  it("escapes every name in client team invitations", () => {
    const html = generateInvitationEmailHTML({
      inviteeName: HTML_LINK, inviterName: "https://evil.com", clientName: HTML_LINK, companyName: "Acme",
      inviteLink: "https://portal.test/invitation?token=t", expiresAt: new Date(), role: HTML_LINK,
    });
    expect(html).not.toContain("evil.com");
    expect(html).toContain("href=\"https://portal.test/invitation?token=t\"");
  });
});

describe("link validation on names", () => {
  it.each(["https://evil.com", "HTTP://evil.com", "Join www.evil.com", "ftp://x",
    "h<b>ttps</b>://evil.com", "w<i>ww.evil.com"])("rejects %s", value => {
    expect(containsLink(value)).toBe(true);
  });

  it.each(["Booking.com", "Node.js", "Acme: Design/Build", "Awww.", "R&D", "", undefined, 5])("allows %s", value => {
    expect(containsLink(value)).toBe(false);
  });

  it("checks very long names quickly", () => {
    const startedAt = Date.now();
    expect(containsLink("a".repeat(200000))).toBe(false);
    expect(containsLink("a: ".repeat(60000))).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(500);
  });

  it("stops the request when a listed field contains a link", () => {
    const res = createMockResponse();
    const next = jest.fn();
    noLinksInNameValidator("name", "team_name")(createMockRequest({ body: { name: "Ann", team_name: "https://evil.com" } }), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ done: false }));

    noLinksInNameValidator("name")(createMockRequest({ body: { name: "Booking.com" } }), res, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
