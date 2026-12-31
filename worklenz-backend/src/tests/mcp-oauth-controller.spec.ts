process.env.FRONTEND_URL = "app.example.com";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), isLocalServer: () => false }));
jest.mock("../shared/entitlements/gates", () => ({ canUseFeature: jest.fn(), teamCanUseFeature: jest.fn() }));
jest.mock("../mcp/oauth/service", () => ({ findClient: jest.fn(), createAuthorizationCode: jest.fn() }));

import McpOAuthController from "../controllers/mcp-oauth-controller";
import { canUseFeature } from "../shared/entitlements/gates";
import { createAuthorizationCode, findClient } from "../mcp/oauth/service";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const mockedCanUse = canUseFeature as jest.Mock;
const mockedFind = findClient as jest.Mock;
const mockedCreateCode = createAuthorizationCode as jest.Mock;

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CLIENT = { id: "cl-uuid", clientId: "wlzc_abc", clientName: "Claude", redirectUris: [REDIRECT] };

const authorizeParams = (overrides: Record<string, unknown> = {}) => ({
  client_id: "wlzc_abc", redirect_uri: REDIRECT, response_type: "code",
  code_challenge: CHALLENGE, code_challenge_method: "S256", scope: "read write", state: "st", ...overrides,
});

const user = (overrides: Record<string, unknown> = {}) => ({
  id: "u-1", team_id: "t-1", organization_id: "o-1", team_name: "Acme", is_guest: false,
  entitlements: { primary_source: "paddle_billing" }, ...overrides,
});

const call = async (
  method: "preview" | "approve" | "deny",
  { query = {}, body = {}, u = user() as unknown } = {}
) => {
  const req = createMockRequest({ user: u, query, body });
  const res = createMockResponse();
  await McpOAuthController[method](req, res);
  return res;
};

describe("McpOAuthController", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedFind.mockResolvedValue(CLIENT);
    mockedCanUse.mockReturnValue(true);
    mockedCreateCode.mockResolvedValue("wlz_ac_issued");
  });

  describe("preview", () => {
    it("describes the client, destination, scopes and workspace for an allowed user", async () => {
      const res = await call("preview", { query: authorizeParams() });
      expect(res.body).toMatchObject({
        done: true,
        body: {
          client_name: "Claude", redirect_host: "claude.ai", requested_scopes: ["read", "write"],
          allowed: true, blocked_reason: null, workspace_name: "Acme",
        },
      });
    });

    it("blocks Pro users, flags lifetime deals and withholds the workspace name", async () => {
      mockedCanUse.mockReturnValue(false);
      const res = await call("preview", { query: authorizeParams(), u: user({ entitlements: { primary_source: "appsumo_ltd" } }) });
      expect(res.body.body).toMatchObject({ allowed: false, blocked_reason: "plan_required", is_lifetime_deal: true, workspace_name: null });
    });

    it("blocks guests", async () => {
      const res = await call("preview", { query: authorizeParams(), u: user({ is_guest: true }) });
      expect(res.body.body).toMatchObject({ allowed: false, blocked_reason: "guest" });
    });

    it("reports invalid requests instead of describing them", async () => {
      const res = await call("preview", { query: authorizeParams({ code_challenge_method: "plain" }) });
      expect(res.body.done).toBe(false);
      mockedFind.mockResolvedValue(null);
      expect((await call("preview", { query: authorizeParams() })).body.done).toBe(false);
    });
  });

  describe("approve", () => {
    it("issues a code bound to the user's active workspace and redirects with state and issuer", async () => {
      const res = await call("approve", { body: { ...authorizeParams(), team_id: "t-1", scopes: ["read"] } });
      expect(mockedCreateCode).toHaveBeenCalledWith({
        client: CLIENT, userId: "u-1", teamId: "t-1", organizationId: "o-1",
        scopes: ["read"], redirectUri: REDIRECT, codeChallenge: CHALLENGE,
      });
      const target = new URL(res.body.body.redirect_url);
      expect(target.origin + target.pathname).toBe(REDIRECT);
      expect(target.searchParams.get("code")).toBe("wlz_ac_issued");
      expect(target.searchParams.get("state")).toBe("st");
      expect(target.searchParams.get("iss")).toBe("https://app.example.com");
    });

    it.each([["another workspace", "t-2"], ["no workspace", undefined]])(
      "issues no code when the request names %s",
      async (_name, team_id) => {
        const res = await call("approve", { body: { ...authorizeParams(), team_id } });
        expect(res.body).toMatchObject({ done: false, body: { code: "workspace_changed" } });
        expect(mockedCreateCode).not.toHaveBeenCalled();
      }
    );

    it("passes on the session's access epoch and redirects nowhere when it was revoked", async () => {
      mockedCreateCode.mockResolvedValue(null);
      const res = await call("approve", { body: { ...authorizeParams(), team_id: "t-1" }, u: user({ access_epoch: 0 }) });
      expect(mockedCreateCode).toHaveBeenCalledWith(expect.objectContaining({ accessEpoch: 0 }));
      expect(res.body).toMatchObject({ done: false, body: null });
    });

    it("defaults to read-only when no scopes are chosen", async () => {
      await call("approve", { body: { ...authorizeParams(), team_id: "t-1" } });
      expect(mockedCreateCode).toHaveBeenCalledWith(expect.objectContaining({ scopes: ["read"] }));
    });

    it("never grants more than the client asked for", async () => {
      const res = await call("approve", { body: { ...authorizeParams({ scope: "read" }), team_id: "t-1", scopes: ["read", "write"] } });
      expect(res.body.done).toBe(false);
      expect(mockedCreateCode).not.toHaveBeenCalled();
    });

    it.each([["bad type", ["read", 5]], ["unknown scope", ["admin"]], ["not an array", "read"]])(
      "rejects malformed scope selections (%s)",
      async (_name, scopes) => {
        const res = await call("approve", { body: { ...authorizeParams(), team_id: "t-1", scopes } });
        expect(res.body.done).toBe(false);
        expect(mockedCreateCode).not.toHaveBeenCalled();
      }
    );

    it("issues no code to Pro users or guests", async () => {
      mockedCanUse.mockReturnValue(false);
      const blocked = await call("approve", { body: { ...authorizeParams(), team_id: "t-1" } });
      expect(blocked.body).toMatchObject({ done: false, body: { code: "plan_required" } });

      mockedCanUse.mockReturnValue(true);
      const guest = await call("approve", { body: { ...authorizeParams(), team_id: "t-1" }, u: user({ is_guest: true }) });
      expect(guest.body).toMatchObject({ done: false, body: { code: "guest" } });
      expect(mockedCreateCode).not.toHaveBeenCalled();
    });

    it("refuses an unregistered redirect URI instead of redirecting to it", async () => {
      const res = await call("approve", { body: { ...authorizeParams({ redirect_uri: "https://evil.example.com/cb" }), team_id: "t-1" } });
      expect(res.body.done).toBe(false);
      expect(res.body.body?.redirect_url).toBeUndefined();
      expect(mockedCreateCode).not.toHaveBeenCalled();
    });

    it("refuses when the workspace cannot be determined", async () => {
      const res = await call("approve", { body: { ...authorizeParams(), team_id: "t-1" }, u: user({ organization_id: undefined }) });
      expect(res.body.done).toBe(false);
      expect(mockedCreateCode).not.toHaveBeenCalled();
    });
  });

  describe("deny", () => {
    it("redirects with access_denied and the state, without issuing a code", async () => {
      const res = await call("deny", { body: authorizeParams() });
      const target = new URL(res.body.body.redirect_url);
      expect(target.searchParams.get("error")).toBe("access_denied");
      expect(target.searchParams.get("state")).toBe("st");
      expect(target.searchParams.has("code")).toBe(false);
      expect(mockedCreateCode).not.toHaveBeenCalled();
    });

    it("refuses an unregistered redirect URI", async () => {
      const res = await call("deny", { body: authorizeParams({ redirect_uri: "https://evil.example.com/cb" }) });
      expect(res.body.done).toBe(false);
    });
  });
});
