const mockTxQuery = jest.fn();
const mockRelease = jest.fn();

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../cron_jobs/helpers", () => ({ __esModule: true, getClientPortalBaseUrl: () => "https://portal.test" }));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn(), sendEmailEnhanced: jest.fn(), EmailRequest: jest.fn() }));
jest.mock("../services/client-portal-v2/notify.service", () => ({ __esModule: true, notifyStaff: jest.fn(), notifyClientUsers: jest.fn() }));
jest.mock("../services/client-portal-v2/preview.service", () => ({ __esModule: true, loadContactSubject: jest.fn() }));
jest.mock("../services/client-portal-v2/client-read.service", () => ({
  __esModule: true,
  listClientApprovals: jest.fn(async () => []),
  listClientChangeRequests: jest.fn(async () => []),
  listClientProjects: jest.fn(async () => []),
}));
jest.mock("../services/client-portal-v2/client-write.service", () => ({ __esModule: true, listClientThreads: jest.fn(async () => []) }));
jest.mock("../services/token-service", () => ({
  __esModule: true,
  default: {
    getClientUserOrganizations: jest.fn(),
    loadClientUserOrganizations: jest.fn(),
    getClientPermissions: jest.fn(async () => []),
    loadClientPermissions: jest.fn(async () => []),
    generateClientToken: jest.fn(() => "signed.jwt"),
    updateOrganizationAccess: jest.fn(),
    recordOrganizationAccess: jest.fn(),
    toTokenOrganizations: jest.fn((organizations: unknown[]) => organizations),
  },
}));

import db from "../config/db";
import { requireEmailCodeSession } from "../middlewares/client-auth-middleware";
import { listClientApprovals } from "../services/client-portal-v2/client-read.service";
import { notFound } from "../services/client-portal-v2/errors";
import { consumeMagicLink, createMagicLink, inspectMagicLink } from "../services/client-portal-v2/magic-links.service";
import { loadContactSubject } from "../services/client-portal-v2/preview.service";
import {
  deviceLabel,
  endAllSessions,
  findActiveSession,
  isLegacyTokenLive,
  isTokenSessionLive,
  listSessions,
  revokeLinkAccess,
} from "../services/client-portal-v2/sessions.service";
import { savePortalSettingsV2 } from "../services/client-portal-v2/settings.service";
import { getLastNudges, listShareRecipients, parseLinkTarget, shareLink } from "../services/client-portal-v2/share-links.service";
import {
  clientPortalLoginRoomName,
  clientPortalSessionRoomName,
  disconnectClientLoginSockets,
  disconnectClientSessionSockets,
} from "../socket.io/client-portal-room";
import TokenService from "../services/token-service";
import { clientCan } from "../shared/client-portal-permissions";
import { createQueryResult } from "./utils/db-mock";

const mockedQuery = db.query as jest.Mock;
const mockedConnect = (db.pool as any).connect as jest.Mock;
const mockedSubject = loadContactSubject as jest.Mock;
const mockedApprovals = listClientApprovals as jest.Mock;
const tokens = TokenService as unknown as Record<string, jest.Mock>;

type Handler = [RegExp, unknown[]];
const route = (mock: jest.Mock, handlers: Handler[]) =>
  mock.mockImplementation(async (sql: string) =>
    createQueryResult((handlers.find(([pattern]) => pattern.test(String(sql)))?.[1] ?? []) as any[])
  );
const callOf = (mock: jest.Mock, pattern: RegExp) => mock.mock.calls.find(([sql]) => pattern.test(String(sql)));
const ran = (mock: jest.Mock, pattern: RegExp) => callOf(mock, pattern) !== undefined;

const CONTACT = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const APPROVAL = "33333333-3333-4333-8333-333333333333";
const TOKEN = "A".repeat(43);
const actor = { side: "internal", name: "Dana Lee", userId: "user-1" } as any;

const USABLE = /FROM client_portal_magic_links l/;
const linkRow = (overrides: Record<string, unknown> = {}) => ({
  id: "link-1", team_id: "team-1", client_id: "client-1", contact_id: "cc-1", target_type: "approval", target_id: APPROVAL,
  created_by_name: "Dana Lee", contact_name: "Alex Morgan", activated_at: new Date(), client_name: "Brandbase",
  workspace_name: "Studio", thread_project_id: null, login_id: "login-1", login_name: "Alex Morgan", login_role: "member",
  login_email: "alex@brandbase.com", login_status: "active", ...overrides,
});

beforeEach(() => {
  [mockedQuery, mockTxQuery, mockRelease, mockedConnect, mockedSubject, mockedApprovals].forEach(mock => mock.mockReset());
  Object.values(tokens).forEach(mock => mock.mockReset());
  tokens.loadClientPermissions.mockResolvedValue([]);
  tokens.getClientPermissions.mockResolvedValue([]);
  tokens.recordOrganizationAccess.mockResolvedValue(undefined);
  tokens.updateOrganizationAccess.mockResolvedValue(undefined);
  tokens.generateClientToken.mockReturnValue("signed.jwt");
  tokens.toTokenOrganizations.mockImplementation((organizations: unknown[]) => organizations);
  mockedConnect.mockResolvedValue({ query: mockTxQuery, release: mockRelease });
  mockedApprovals.mockResolvedValue([]);
  route(mockedQuery, []);
  route(mockTxQuery, []);
});

describe("what a person may do", () => {
  const person = (role: string, canApprove = false, seesBilling = false) => ({ role, canApprove, seesBilling }) as any;

  it("lets a Client Admin approve and see billing whatever the flags say", () => {
    expect(clientCan(person("admin"), "approve")).toBe(true);
    expect(clientCan(person("admin"), "view_billing")).toBe(true);
  });
  it("lets a Member do either only when ticked", () => {
    expect(clientCan(person("member"), "approve")).toBe(false);
    expect(clientCan(person("member"), "view_billing")).toBe(false);
    expect(clientCan(person("member", true, true), "approve")).toBe(true);
    expect(clientCan(person("member", true, true), "view_billing")).toBe(true);
  });
  it("never lets a Viewer approve, even with the flag set", () => {
    expect(clientCan(person("viewer", true, true), "approve")).toBe(false);
    expect(clientCan(person("viewer", true, true), "view_billing")).toBe(true);
  });
});

describe("sign-in links", () => {
  it("puts the token in the fragment, stores only its hash, and replaces the unused link for the same item", async () => {
    route(mockTxQuery, [[/INSERT INTO client_portal_magic_links/, [{ expires_at: "2026-12-26T00:00:00Z" }]]]);
    const { url } = await createMagicLink({ query: mockTxQuery } as any, {
      teamId: "team-1", clientId: CLIENT, contactId: CONTACT,
      target: { type: "approval", id: APPROVAL }, createdBy: { userId: "user-1", name: "Dana Lee" },
    });
    const token = /^https:\/\/portal\.test\/go#([A-Za-z0-9_-]{43})$/.exec(url)?.[1];
    expect(token).toBeDefined();
    const params = callOf(mockTxQuery, /INSERT INTO client_portal_magic_links/)![1] as unknown[];
    expect(params).not.toContain(token);
    expect(params[5]).toMatch(/^[0-9a-f]{64}$/);
    expect(ran(mockTxQuery, /UPDATE client_portal_magic_links SET revoked_at/)).toBe(true);
  });

  it("inspecting never uses the link up", async () => {
    route(mockedQuery, [[USABLE, [linkRow()]]]);
    await expect(inspectMagicLink(TOKEN)).resolves.toEqual({
      status: "ready", firstName: "Alex", workspaceName: "Studio", organizationId: linkRow().team_id,
      targetType: "approval", targetId: APPROVAL, targetProjectId: null,
    });
    expect(mockedQuery.mock.calls.every(([sql]) => /^\s*SELECT/.test(String(sql)))).toBe(true);
  });

  it("answers a malformed and an unknown token alike, and does not query for a malformed one", async () => {
    await expect(inspectMagicLink("short")).resolves.toEqual({ status: "expired" });
    expect(mockedQuery).not.toHaveBeenCalled();
    await expect(inspectMagicLink(TOKEN)).resolves.toEqual({ status: "expired" });
  });

  it.each([
    ["never signed in", { activated_at: null }],
    ["has no login", { login_id: null }],
    ["has a login that is still pending", { login_status: "pending" }],
  ])("asks for an email code first when the person %s, and keeps the link", async (_label, overrides) => {
    route(mockTxQuery, [[USABLE, [linkRow(overrides)]]]);
    await expect(consumeMagicLink({ token: TOKEN })).rejects.toMatchObject({ status: 403, code: "SIGN_IN_REQUIRED" });
    expect(ran(mockTxQuery, /SET consumed_at/)).toBe(false);
  });

  it("signs in for that one client only, once, inside the transaction", async () => {
    route(mockTxQuery, [
      [USABLE, [linkRow()]],
      [/INSERT INTO client_user_sessions/, [{ id: "session-1" }]],
      [/SELECT name, company_name FROM clients/, [{ name: "Brandbase", company_name: "Brandbase Ltd" }]],
    ]);
    const here = { id: "o-1", name: "Studio", teamId: "team-1", clientId: "client-1", isDefault: false };
    tokens.loadClientUserOrganizations.mockResolvedValue([{ ...here, id: "o-2", teamId: "team-2", clientId: "client-2", isDefault: true }, here]);
    const session = await consumeMagicLink({ token: TOKEN, userAgent: "x" });
    expect(session).toMatchObject({
      token: "signed.jwt",
      targetType: "approval",
      targetId: APPROVAL,
      user: { clientName: "Brandbase", companyName: "Brandbase Ltd" },
    });
    expect(tokens.loadClientUserOrganizations).toHaveBeenCalledWith("login-1", { query: mockTxQuery, release: mockRelease });
    expect(tokens.loadClientPermissions).toHaveBeenCalledWith("client-1", { query: mockTxQuery, release: mockRelease });
    expect(tokens.recordOrganizationAccess).toHaveBeenCalledWith("login-1", "team-1", { query: mockTxQuery, release: mockRelease });
    expect(tokens.generateClientToken).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "client-1", organizationId: "team-1", sessionId: "session-1", authMethod: "link" })
    );
    expect(session.user.organizations.map((org: { clientId: string }) => org.clientId)).toEqual(["client-1"]);
    expect(String(callOf(mockTxQuery, USABLE)![0])).toContain("FOR UPDATE OF l");
    expect(ran(mockTxQuery, /SET consumed_at/)).toBe(true);
    expect(ran(mockTxQuery, /UPDATE client_users SET last_login/)).toBe(true);
    // All session-build queries ran on tx, not the shared pool.
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("propagates DB errors from organization loading instead of reporting the link expired", async () => {
    route(mockTxQuery, [[USABLE, [linkRow()]]]);
    const dbError = new Error("connection timeout");
    tokens.loadClientUserOrganizations.mockRejectedValue(dbError);
    await expect(consumeMagicLink({ token: TOKEN })).rejects.toBe(dbError);
    expect(ran(mockTxQuery, /SET consumed_at/)).toBe(false);
    expect(ran(mockTxQuery, /^ROLLBACK$/)).toBe(true);
  });

  it("rolls back link consumption if building the session fails inside the transaction", async () => {
    route(mockTxQuery, [
      [USABLE, [linkRow()]],
      [/INSERT INTO client_user_sessions/, [{ id: "session-1" }]],
    ]);
    const here = { id: "o-1", name: "Studio", teamId: "team-1", clientId: "client-1", isDefault: true };
    tokens.loadClientUserOrganizations.mockResolvedValue([here]);
    const dbError = new Error("permissions lookup failed");
    tokens.loadClientPermissions.mockRejectedValue(dbError);
    await expect(consumeMagicLink({ token: TOKEN })).rejects.toBe(dbError);
    expect(ran(mockTxQuery, /^ROLLBACK$/)).toBe(true);
    expect(ran(mockTxQuery, /^COMMIT$/)).toBe(false);
  });

  it("rolls back link consumption if recording organization access fails inside the transaction", async () => {
    route(mockTxQuery, [
      [USABLE, [linkRow()]],
      [/INSERT INTO client_user_sessions/, [{ id: "session-1" }]],
      [/SELECT name, company_name FROM clients/, [{ name: "Brandbase", company_name: "Brandbase Ltd" }]],
    ]);
    const here = { id: "o-1", name: "Studio", teamId: "team-1", clientId: "client-1", isDefault: true };
    tokens.loadClientUserOrganizations.mockResolvedValue([here]);
    const dbError = new Error("org access update failed");
    tokens.recordOrganizationAccess.mockRejectedValue(dbError);
    await expect(consumeMagicLink({ token: TOKEN })).rejects.toBe(dbError);
    expect(ran(mockTxQuery, /^ROLLBACK$/)).toBe(true);
    expect(ran(mockTxQuery, /^COMMIT$/)).toBe(false);
  });

  it("refuses a used link with 410", async () => {
    await expect(consumeMagicLink({ token: TOKEN })).rejects.toMatchObject({ status: 410, code: "LINK_EXPIRED" });
    expect(ran(mockTxQuery, /INSERT INTO client_user_sessions/)).toBe(false);
  });
});

describe("sessions", () => {
  const claims = { sessionId: "s-1", clientUserId: "login-1", clientId: "client-1", organizationId: "team-1" };
  const SESSION = /FROM client_user_sessions/;

  it("refuses a link session used for another client", async () => {
    route(mockedQuery, [[SESSION, [{ id: "s-1", auth_method: "link", client_id: "client-2", team_id: "team-1", stale: false }]]]);
    await expect(findActiveSession(db as any, claims)).resolves.toBeNull();
  });
  it("takes the sign-in method from the row, and counts use at most once an hour", async () => {
    route(mockedQuery, [[SESSION, [{ id: "s-1", auth_method: "link", client_id: "client-1", team_id: "team-1", stale: false }]]]);
    await expect(findActiveSession(db as any, { ...claims, authMethod: "otp" })).resolves.toEqual({ id: "s-1", authMethod: "link" });
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });
  it("is dead once ended, and still accepts a token from before sessions existed", async () => {
    await expect(isTokenSessionLive(db as any, claims)).resolves.toBe(false);
    await expect(isTokenSessionLive(db as any, { clientId: "c", organizationId: "t" })).resolves.toBe(true);
    await expect(isTokenSessionLive(db as any, { clientId: "c", organizationId: "t", authMethod: "link" })).resolves.toBe(false);
  });
  it("shows a link session only itself", async () => {
    await listSessions(db as any, { clientUserId: "login-1", current: { id: "s-1", authMethod: "link" } });
    expect(mockedQuery.mock.calls[0][1]).toEqual(["login-1", "s-1", "s-1"]);
  });
  it("ends unused links and link sessions together and returns ended session ids", async () => {
    route(mockedQuery, [[/UPDATE client_user_sessions SET revoked_at/, [{ id: "s-1" }, { id: "s-2" }]]]);
    const ended = await revokeLinkAccess(db as any, { contactId: "cc-1" });
    expect(ended).toEqual(["s-1", "s-2"]);
    expect(ran(mockedQuery, /UPDATE client_portal_magic_links SET revoked_at/)).toBe(true);
    expect(ran(mockedQuery, /UPDATE client_user_sessions SET revoked_at[\s\S]*auth_method = 'link'[\s\S]*RETURNING id/)).toBe(true);
  });
  it("records signed_out_all_at when ending all sessions", async () => {
    await endAllSessions(db as any, "login-1");
    // The login row first: it is what a legacy token's upgrade waits for.
    expect(String(mockedQuery.mock.calls[0][0])).toMatch(/UPDATE client_users SET signed_out_all_at = clock_timestamp\(\) WHERE id = \$1/);
    expect(String(mockedQuery.mock.calls[1][0])).toMatch(/UPDATE client_user_sessions SET revoked_at = NOW\(\) WHERE client_user_id = \$1/);
  });
  it("refuses legacy tokens issued at or before signed_out_all_at (whole-second iat) and allows newer ones", async () => {
    const cutoff = new Date("2026-12-25T10:00:00.750Z");
    const cutoffSec = Math.floor(cutoff.getTime() / 1000);
    route(mockedQuery, [[/SELECT signed_out_all_at FROM client_users/, [{ signed_out_all_at: cutoff }]]]);
    const base = { clientUserId: "login-1", clientId: "c", organizationId: "t" };
    await expect(isLegacyTokenLive(db as any, { ...base, iat: cutoffSec - 1 })).resolves.toBe(false);
    await expect(isLegacyTokenLive(db as any, { ...base, iat: cutoffSec })).resolves.toBe(false);
    await expect(isLegacyTokenLive(db as any, { ...base, iat: cutoffSec + 1 })).resolves.toBe(true);
    await expect(isLegacyTokenLive(db as any, { ...base })).resolves.toBe(false);
    await expect(isTokenSessionLive(db as any, { ...base, iat: cutoffSec })).resolves.toBe(false);
    await expect(isTokenSessionLive(db as any, { ...base, iat: cutoffSec + 1 })).resolves.toBe(true);
  });
  it("disconnects only targeted session or login rooms and safely skips missing io", () => {
    const disconnectSockets = jest.fn();
    const io = { in: jest.fn(() => ({ disconnectSockets })) } as any;
    disconnectClientSessionSockets(null, "s-1");
    disconnectClientLoginSockets(undefined, "login-1");
    disconnectClientSessionSockets(io, ["s-1", "s-2"]);
    expect(io.in).toHaveBeenCalledWith(clientPortalSessionRoomName("s-1"));
    expect(io.in).toHaveBeenCalledWith(clientPortalSessionRoomName("s-2"));
    expect(disconnectSockets).toHaveBeenCalledTimes(2);
    expect(disconnectSockets).toHaveBeenCalledWith(true);
    disconnectClientLoginSockets(io, "login-1");
    expect(io.in).toHaveBeenCalledWith(clientPortalLoginRoomName("login-1"));
  });
  it("names a device", () => {
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605 Version/18.0 Mobile Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceLabel(undefined)).toBe("");
  });

  const stepUp = async (authMethod: "otp" | "link") => {
    const json = jest.fn();
    const res = { status: jest.fn(() => ({ json })) } as any;
    const next = jest.fn();
    await requireEmailCodeSession({ clientSession: { id: "s-1", authMethod } } as any, res, next);
    return { res, json, next };
  };
  it("asks a link session for an email code before anything sensitive", async () => {
    const { res, json, next } = await stepUp("link");
    expect(res.status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ body: expect.objectContaining({ code: "STEP_UP_REQUIRED" }) }));
    expect(next).not.toHaveBeenCalled();
    expect((await stepUp("otp")).next).toHaveBeenCalled();
  });
});

describe("sharing with a person", () => {
  const DETAILS = /FROM client_contacts cc\s+JOIN clients c ON c\.id = cc\.client_id AND c\.deleted_at IS NULL/;
  const details = (overrides: Record<string, unknown> = {}) => ({
    name: "Alex Morgan", phone: "+94 77 123 4567", language: "es", client_id: CLIENT, client_name: "Brandbase",
    sign_in_required: false, portal_active: true, ...overrides,
  });
  const subject = { contactId: CONTACT, clientId: CLIENT, teamId: "team-1", role: "member", canApprove: true, seesBilling: false, name: "Alex Morgan", email: "a@b.co", clientUserId: "login-1" };
  const share = (body: Record<string, unknown>) => shareLink({ teamId: "team-1", actor, body });
  const approvalBody = { contact_id: CONTACT, target_type: "approval", target_id: APPROVAL, channel: "whatsapp" };

  beforeEach(() => {
    mockedSubject.mockResolvedValue(subject);
    route(mockedQuery, [[DETAILS, [details()]]]);
    route(mockTxQuery, [[/INSERT INTO client_portal_magic_links/, [{ expires_at: "2026-12-26T00:00:00Z" }]]]);
  });

  it("makes a link for an item the person can open, and records who shared it", async () => {
    mockedApprovals.mockResolvedValue([{ id: APPROVAL, title: "Homepage", can_decide: true }]);
    await expect(share(approvalBody)).resolves.toMatchObject({
      url: expect.stringContaining("/go#"), sign_in_required: false, contact_phone: "+94 77 123 4567", contact_language: "es",
    });
    const audit = JSON.stringify(callOf(mockTxQuery, /INSERT INTO client_portal_audit_events/)![1]);
    expect(audit).toContain("Portal link shared");
    expect(audit).toContain(APPROVAL);
    expect(audit).not.toContain("/go#");
  });

  it("lowercases uppercase target UUIDs before matching items", async () => {
    const upperApproval = "33333333-3333-4333-8333-ABCDEFABCDEF";
    const lowerApproval = upperApproval.toLowerCase();
    expect(parseLinkTarget("approval", upperApproval)).toEqual({ type: "approval", id: lowerApproval });
    mockedApprovals.mockResolvedValue([{ id: lowerApproval, title: "Homepage", can_decide: true }]);
    await expect(share({ ...approvalBody, target_id: upperApproval })).resolves.toMatchObject({
      url: expect.stringContaining("/go#"),
    });
  });

  it("refuses an item this person cannot open, and makes nothing", async () => {
    await expect(share(approvalBody)).rejects.toMatchObject({ status: 409, code: "ITEM_NOT_VISIBLE" });
    expect(mockedConnect).not.toHaveBeenCalled();
  });

  it("refuses an invoice for a person without billing access", async () => {
    await expect(share({ ...approvalBody, target_type: "invoice" })).rejects.toMatchObject({ code: "ITEM_NOT_VISIBLE" });
  });

  it("refuses a deactivated person or client", async () => {
    mockedSubject.mockRejectedValue(notFound("Client user"));
    await expect(share({ contact_id: CONTACT, channel: "copy" })).rejects.toMatchObject({ status: 409, code: "CONTACT_UNAVAILABLE" });
    route(mockedQuery, [[DETAILS, [details({ portal_active: false })]]]);
    await expect(share({ contact_id: CONTACT, channel: "copy" })).rejects.toMatchObject({ code: "CONTACT_UNAVAILABLE" });
  });

  it("undoes the link when the person was deactivated while it was being made", async () => {
    mockedSubject.mockResolvedValueOnce(subject).mockRejectedValueOnce(notFound("Client user"));
    await expect(share({ contact_id: CONTACT, channel: "copy" })).rejects.toMatchObject({ code: "CONTACT_UNAVAILABLE" });
    expect(ran(mockTxQuery, /^ROLLBACK$/)).toBe(true);
    expect(ran(mockTxQuery, /^COMMIT$/)).toBe(false);
  });

  it("holds the client, then the contact, before looking at access again", async () => {
    await share({ contact_id: CONTACT, channel: "copy" });
    const at = (pattern: RegExp) => mockTxQuery.mock.calls.findIndex(([sql]) => pattern.test(String(sql)));
    const held = at(/FROM clients .* FOR KEY SHARE/);
    expect(held).toBeGreaterThan(-1);
    expect(at(/FROM client_contacts WHERE id = \$1 FOR NO KEY UPDATE/)).toBeGreaterThan(held);
    expect(mockedSubject.mock.calls[1][0].query).toBe(mockTxQuery);
  });

  it("answers 404 for a person of another workspace", async () => {
    route(mockedQuery, []);
    await expect(share({ contact_id: CONTACT, channel: "copy" })).rejects.toMatchObject({ status: 404 });
  });

  it("only records the message when no link is wanted", async () => {
    await expect(share({ contact_id: CONTACT, channel: "whatsapp", include_link: false })).resolves.toMatchObject({ url: null, expires_at: null });
    expect(ran(mockTxQuery, /INSERT INTO client_portal_magic_links/)).toBe(false);
    expect(JSON.stringify(callOf(mockTxQuery, /INSERT INTO client_portal_audit_events/)![1])).toContain("WhatsApp message prepared");
  });

  it.each([
    [{ contact_id: "x", channel: "copy" }],
    [{ contact_id: CONTACT, channel: "sms" }],
    [{ contact_id: CONTACT, channel: "copy", include_link: false }],
    [{ contact_id: CONTACT, channel: "copy", target_type: "task", target_id: APPROVAL }],
    [{ contact_id: CONTACT, channel: "copy", target_type: "approval" }],
  ])("refuses invalid input %j", async body => {
    await expect(share(body)).rejects.toMatchObject({ status: 400 });
  });

  it("lists who can open the item, whoever decides first", async () => {
    route(mockedQuery, [
      [/AS workspace_name/, [{ client_name: "Brandbase", workspace_name: "Studio" }]],
      [/SELECT cc\.id\s+FROM client_contacts cc/, [{ id: "a" }, { id: "b" }, { id: "c" }]],
      [DETAILS, [details()]],
    ]);
    mockedSubject.mockImplementation(async (_q, _team, id: string) => ({ ...subject, contactId: id }));
    mockedApprovals.mockImplementation(async (_q, who: { contactId: string }) =>
      who.contactId === "b" ? [] : [{ id: APPROVAL, title: "Homepage", can_decide: who.contactId === "c" }]
    );
    const result = await listShareRecipients({
      teamId: "team-1", senderName: "Dana Lee", query: { client_id: CLIENT, target_type: "approval", target_id: APPROVAL },
    });
    expect(result.recipients.map(person => person.contact_id)).toEqual(["c", "a"]);
    expect(result).toMatchObject({ item_label: "Homepage", client_name: "Brandbase", workspace_name: "Studio", sender_name: "Dana Lee" });
  });

  it("reports the last nudge per item", async () => {
    route(mockedQuery, [[/client_portal_audit_events/, [{ item_id: APPROVAL, created_at: "2026-12-25T08:00:00Z", actor_name: "Dana Lee", channel: "copy", contact_name: "Alex" }]]]);
    const nudges = await getLastNudges(db as any, "team-1", [APPROVAL]);
    expect(nudges.get(APPROVAL)).toEqual({ at: "2026-12-25T08:00:00.000Z", by_name: "Dana Lee", channel: "copy", contact_name: "Alex" });
    mockedQuery.mockClear();
    await expect(getLastNudges(db as any, "team-1", [])).resolves.toEqual(new Map());
    expect(mockedQuery).not.toHaveBeenCalled();
  });
});

describe("message templates and WhatsApp events", () => {
  const save = (patch: any) => savePortalSettingsV2(db as any, { teamId: "team-1", actor, patch });

  beforeEach(() => {
    const row = { visible_invoices: false, poc_can_add_users: true, poc_can_remove_users: true, client_email_events: {}, team_email_events: {}, client_whatsapp_events: {}, message_templates: { invite: "Hi {first_name}" } };
    route(mockedQuery, [[/client_portal_settings/, [row]]]);
    route(mockTxQuery, [[/client_portal_settings/, [row]]]);
  });

  it.each([
    [{ message_templates: { birthday: "x" } }],
    [{ message_templates: { invite: "x".repeat(1001) } }],
    [{ message_templates: { invite: 5 } }],
    [{ client_whatsapp_events: { nope: true } }],
    [{ team_email_events: { payment_submitted: "yes" } }],
  ])("refuses %j", async patch => {
    await expect(save(patch)).rejects.toMatchObject({ status: 400 });
  });

  it("goes back to the default when a template is emptied, and leaves the rest alone", async () => {
    const saved = await save({ message_templates: { invite: "  " }, client_whatsapp_events: { file_shared: true } });
    expect(saved.message_templates).toEqual({ invite: null, approval: null, general: null });
    expect(saved.client_whatsapp_events).toMatchObject({ approval_request: true, file_shared: true, comment_or_reply: false });
    expect(saved.team_email_events.payment_submitted).toBe(false);
  });
});
