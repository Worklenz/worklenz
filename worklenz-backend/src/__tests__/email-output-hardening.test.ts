import path from "path";
import pug from "pug";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn(), sendEmailEnhanced: jest.fn(), EmailRequest: jest.fn() }));
jest.mock("../shared/file-constants", () => ({ __esModule: true, default: { getEmailTemplate: () => "[VAR_PORTAL_LINK]" } }));

import db from "../config/db";
import BillingController from "../controllers/billing-controller";
import ClientPortalClientsController from "../controllers/client-portal/client-portal-clients-controller";
import ClientPortalTeamController from "../controllers/client-portal/client-portal-team-controller";
import { getModel } from "../cron_jobs/notifications-job";
import { inviteContact } from "../services/client-contacts-service";
import { sendEmail } from "../shared/email";
import { createMockRequest, createMockResponse } from "../tests/utils/express-mock";

const mockedQuery = db.query as jest.Mock;
const mockedSendEmail = sendEmail as jest.Mock;
const LINK = "<a href=\"https://evil.example\">Reset</a>";
const user = { id: "u-1", team_id: "team-1", name: "Ann" };

const limitReached = (rows: Record<string, unknown>[]) =>
  mockedQuery.mockImplementation(async (sql: string) => {
    if (sql.includes("reserve_security_invitation")) throw new Error("ERROR_SECURITY_INVITATION_LIMIT");
    if (/^\s*SELECT id[\w\s,]* FROM client_(users|invitations)\s/.test(sql)) return { rows: [] };
    return { rows, rowCount: rows.length };
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("notification email markup", () => {
  it("escapes team, project and task names once in assignment emails", () => {
    const model = getModel({
      name: "Ann",
      teams: [{ name: LINK, projects: [{ id: "p-1", name: "R&amp;D", tasks: [{ id: "t-1", name: "Q&amp;A &lt;b&gt;" }] }] }],
    });
    const html = pug.renderFile(
      path.resolve(__dirname, "../../worklenz-email-templates/email-notifications/task-assignee-change.pug"),
      model as Record<string, unknown>,
    );
    expect(html).not.toContain("<a href=\"https://evil.example\"");
    expect(html).toContain("&lt;a href=");
    expect(html).toContain("R&amp;D");
    expect(html).toContain("Q&amp;A &lt;b&gt;");
    expect(html).not.toContain("&amp;amp;");
  });

  it("escapes the contact number sent to support", async () => {
    await BillingController.contactUs(createMockRequest({ user, query: { contactNo: LINK } }), createMockResponse());
    const { html } = mockedSendEmail.mock.calls[0][0];
    expect(html).not.toContain(LINK);
    expect(html).toContain("&lt;a href=");
  });
});

describe("client portal invitation limit", () => {
  const client = { id: "c-1", name: "Acme", email: "a@acme.example", status: "active" };

  it.each([
    ["client", () => ClientPortalClientsController.sendInvitationToExistingClient, { id: "c-1" }, {}],
    ["client team member", () => ClientPortalTeamController.inviteTeamMember, { id: "c-1" }, { email: "b@acme.example", name: "Bo" }],
  ])("rejects a %s invitation with 429 and stores nothing", async (_label, handler, params, body) => {
    limitReached([client]);
    const res = createMockResponse();
    await handler()(createMockRequest({ user, params, body }), res);
    expect(res.statusCode).toBe(429);
    expect(res.body.body).toEqual({ error_code: "invitationLimit" });
    expect(mockedSendEmail).not.toHaveBeenCalled();
    expect(mockedQuery.mock.calls.some(([sql]) => sql.includes("INTO client_invitations"))).toBe(false);
  });

  it("hands back the link instead of emailing a company user", async () => {
    limitReached([{ id: "cc-1", client_id: "c-1", name: "Bo", email: "b@acme.example", team_name: "T", expires_at: "2027-01-01" }]);
    const result = await inviteContact({ teamId: "team-1", contactId: "cc-1", invitedBy: "u-1", delivery: "email" });
    expect(result.emailSent).toBe(false);
    expect(result.link).toContain("/invite?token=");
    expect(mockedSendEmail).not.toHaveBeenCalled();
  });

  it("reports invitationSent from sendEmail delivery result", async () => {
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/^\s*SELECT id[\w\s,]* FROM client_(users|invitations)\s/.test(sql)) return { rows: [] };
      if (sql.includes("SELECT name FROM teams")) return { rows: [{ name: "T" }] };
      return { rows: [client], rowCount: 1 };
    });
    mockedSendEmail.mockResolvedValueOnce(null);
    const res = createMockResponse();
    await ClientPortalClientsController.sendInvitationToExistingClient(
      createMockRequest({ user, params: { id: "c-1" }, body: {} }),
      res,
    );
    expect(res.body.body.invitationSent).toBe(false);
  });
});
