process.env.FRONTEND_URL = "app.example.com";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn() },
}));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), isLocalServer: () => false }));
jest.mock("../shared/entitlements/gates", () => ({ teamCanUseFeature: jest.fn() }));

import db from "../config/db";
import { teamCanUseFeature } from "../shared/entitlements/gates";
import { getResourceUrl } from "../mcp/config";
import {
  OAuthError,
  createAuthorizationCode,
  exchangeAuthorizationCode,
  refreshTokens,
  revokeToken,
} from "../mcp/oauth/service";
import { hashToken } from "../mcp/tokens";

const mockedDb = db as jest.Mocked<typeof db>;
const mockedCanUse = teamCanUseFeature as jest.Mock;

const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

const makeTx = (handler: (sql: string, params?: unknown[]) => { rows: unknown[] }) => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const tx = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return /^\s*(BEGIN|COMMIT|ROLLBACK)/.test(sql) ? { rows: [] } : handler(sql, params);
    }),
    release: jest.fn(),
  };
  mockedDb.connect.mockResolvedValue(tx as never);
  return { calls, has: (needle: string) => calls.some((c) => c.sql.includes(needle)) };
};

const codeRow = (overrides: Record<string, unknown> = {}) => ({
  id: "ac-1", client_id: "cl-uuid", user_id: "u-1", team_id: "t-1", organization_id: "o-1",
  scopes: ["read"], redirect_uri: "https://claude.ai/cb", code_challenge: CHALLENGE,
  consumed_at: null, expired: false, public_client_id: "wlzc_abc", ...overrides,
});

const connRow = (overrides: Record<string, unknown> = {}) => ({
  id: "c-1", team_id: "t-1", scopes: ["read", "write"], revoked_at: null, expired: false,
  is_current: true, public_client_id: "wlzc_abc", ...overrides,
});

const exchange = (overrides: Record<string, unknown> = {}) =>
  exchangeAuthorizationCode({
    code: "wlz_ac_code", clientId: "wlzc_abc", redirectUri: "https://claude.ai/cb", codeVerifier: VERIFIER, ...overrides,
  });

const expectOAuthError = async (promise: Promise<unknown>, error: string, description?: RegExp) => {
  const thrown = await promise.then(() => null, (e) => e);
  expect(thrown).toBeInstanceOf(OAuthError);
  expect(thrown.error).toBe(error);
  if (description) expect(thrown.description).toMatch(description);
};

describe("exchangeAuthorizationCode", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedCanUse.mockResolvedValue(true);
  });

  it("issues tokens, consumes the code, replaces the old grant and stores only hashes", async () => {
    const tx = makeTx((sql) => ({ rows: sql.includes("FROM mcp_authorization_codes") ? [codeRow()] : [] }));
    const tokens = await exchange();

    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "read" });
    expect(tokens.access_token).toMatch(/^wlz_at_/);
    expect(tokens.refresh_token).toMatch(/^wlz_rt_/);
    expect(tx.has("SET consumed_at = NOW()")).toBe(true);
    expect(tx.has("SET revoked_at = NOW()")).toBe(true);
    expect(tx.has("INSERT INTO mcp_connections")).toBe(true);
    expect(tx.calls.some((c) => c.sql === "COMMIT")).toBe(true);

    const everything = JSON.stringify(tx.calls);
    expect(everything).not.toContain(tokens.access_token);
    expect(everything).not.toContain(tokens.refresh_token);
    expect(everything).toContain(hashToken(tokens.access_token));
    expect(mockedCanUse).toHaveBeenCalledWith("t-1", "mcp_hosted");
  });

  it("rejects an unknown code or one issued to another client", async () => {
    makeTx(() => ({ rows: [] }));
    await expectOAuthError(exchange(), "invalid_grant");
    makeTx(() => ({ rows: [codeRow({ public_client_id: "wlzc_other" })] }));
    await expectOAuthError(exchange(), "invalid_grant");
  });

  it("revokes the resulting connection and commits when a code is replayed", async () => {
    const tx = makeTx((sql) => ({
      rows: sql.includes("FROM mcp_authorization_codes")
        ? [codeRow({ consumed_at: new Date(), connection_id: "conn-1" })]
        : [],
    }));
    await expectOAuthError(exchange(), "invalid_grant", /already used/);
    expect(tx.has("UPDATE mcp_connections SET revoked_at = NOW()")).toBe(true);
    expect(tx.calls.some((c) => c.sql === "COMMIT")).toBe(true);
    expect(tx.has("INSERT INTO mcp_connections")).toBe(false);
  });

  it.each([
    ["expired code", { expired: true }, undefined, /expired/],
    ["different redirect_uri", {}, { redirectUri: "https://evil.example.com/cb" }, /redirect_uri/],
    ["wrong PKCE verifier", {}, { codeVerifier: "x".repeat(43) }, /PKCE/],
    ["missing PKCE verifier", {}, { codeVerifier: undefined }, /PKCE/],
  ])("rejects %s without consuming the code", async (_name, rowOverrides, inputOverrides, message) => {
    const tx = makeTx((sql) => ({ rows: sql.includes("FROM mcp_authorization_codes") ? [codeRow(rowOverrides)] : [] }));
    await expectOAuthError(exchange(inputOverrides), "invalid_grant", message as RegExp);
    expect(tx.has("SET consumed_at")).toBe(false);
    expect(tx.has("INSERT INTO mcp_connections")).toBe(false);
  });

  it("refuses when the workspace no longer has hosted MCP and leaves the code unconsumed", async () => {
    mockedCanUse.mockResolvedValue(false);
    const tx = makeTx((sql) => ({ rows: sql.includes("FROM mcp_authorization_codes") ? [codeRow()] : [] }));
    await expectOAuthError(exchange(), "invalid_grant", /plan/);
    expect(tx.has("SET consumed_at")).toBe(false);
  });

  it("rejects a resource that is not this server before touching the database", async () => {
    await expectOAuthError(exchange({ resource: "https://other.example.com/mcp" }), "invalid_target");
    expect(mockedDb.connect).not.toHaveBeenCalled();
    makeTx((sql) => ({ rows: sql.includes("FROM mcp_authorization_codes") ? [codeRow()] : [] }));
    await expect(exchange({ resource: getResourceUrl() })).resolves.toBeDefined();
  });

  it("rolls back and rethrows on unexpected database errors", async () => {
    const tx = makeTx(() => {
      throw new Error("db down");
    });
    await expect(exchange()).rejects.toThrow("db down");
    expect(tx.calls.some((c) => c.sql === "ROLLBACK")).toBe(true);
  });
});

describe("refreshTokens", () => {
  const refresh = (overrides: Record<string, unknown> = {}) =>
    refreshTokens({ refreshToken: "wlz_rt_old", clientId: "wlzc_abc", ...overrides });

  beforeEach(() => {
    jest.resetAllMocks();
    mockedCanUse.mockResolvedValue(true);
  });

  it("rotates both tokens, keeps the old refresh hash for reuse detection and stores only hashes", async () => {
    const tx = makeTx((sql) => ({ rows: sql.includes("FROM mcp_connections") ? [connRow()] : [] }));
    const tokens = await refresh();

    expect(tokens.scope).toBe("read write");
    const update = tx.calls.find((c) => c.sql.includes("previous_refresh_token_hashes = array_append"));
    expect(update).toBeDefined();
    expect(JSON.stringify(tx.calls)).not.toContain(tokens.refresh_token);
    expect(update?.params).toContain(hashToken(tokens.refresh_token));
    expect(tx.calls.some((c) => c.sql === "COMMIT")).toBe(true);
  });

  it("treats a previously used refresh token as theft: revokes the connection and commits", async () => {
    const tx = makeTx((sql) => ({ rows: sql.includes("FROM mcp_connections") ? [connRow({ is_current: false })] : [] }));
    await expectOAuthError(refresh(), "invalid_grant", /already used/);
    expect(tx.has("SET revoked_at = COALESCE(revoked_at, NOW())")).toBe(true);
    expect(tx.calls.some((c) => c.sql === "COMMIT")).toBe(true);
  });

  it.each([
    ["unknown token", null, /invalid/],
    ["other client", { public_client_id: "wlzc_other" }, /invalid/],
    ["revoked connection", { revoked_at: new Date() }, /revoked/],
    ["expired refresh token", { expired: true }, /expired/],
  ])("refuses %s", async (_name, rowOverrides, message) => {
    makeTx((sql) => ({ rows: sql.includes("FROM mcp_connections") && rowOverrides !== null ? [connRow(rowOverrides)] : [] }));
    await expectOAuthError(refresh(), "invalid_grant", message as RegExp);
  });

  it("revokes and refuses when the user is no longer an active member of the workspace", async () => {
    const tx = makeTx((sql) => ({
      rows: sql.includes("FROM mcp_connections") ? [connRow({ is_active_member: false })] : [],
    }));
    await expectOAuthError(refresh(), "invalid_grant", /membership is no longer active/);
    expect(tx.has("SET revoked_at = NOW()")).toBe(true);
    expect(tx.calls.some((c) => c.sql === "COMMIT")).toBe(true);
  });

  it("refuses to refresh once the workspace has left Business, without rotating", async () => {
    mockedCanUse.mockResolvedValue(false);
    const tx = makeTx((sql) => ({ rows: sql.includes("FROM mcp_connections") ? [connRow()] : [] }));
    await expectOAuthError(refresh(), "invalid_grant", /plan/);
    expect(tx.has("previous_refresh_token_hashes = array_append")).toBe(false);
  });

  it("allows narrowing scope but never widening it", async () => {
    makeTx((sql) => ({ rows: sql.includes("FROM mcp_connections") ? [connRow({ scopes: ["read"] })] : [] }));
    await expectOAuthError(refresh({ scope: "read write" }), "invalid_scope");
    const tx = makeTx((sql) => ({ rows: sql.includes("FROM mcp_connections") ? [connRow()] : [] }));
    const narrowed = await refresh({ scope: "read" });
    expect(narrowed.scope).toBe("read");
    const updateCall = tx.calls.find((c) => c.sql.includes("UPDATE mcp_connections"));
    expect(updateCall?.params).toContainEqual(["read"]);
    await expectOAuthError(refresh({ scope: "admin" }), "invalid_scope");
  });
});

describe("createAuthorizationCode and revokeToken", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedDb.query.mockResolvedValue({ rows: [] } as never);
  });

  it("stores only the code hash and binds the code to the PKCE challenge and resource", async () => {
    mockedDb.query.mockResolvedValue({ rows: [{ id: "ac-1" }] } as never);
    const code = await createAuthorizationCode({
      client: { id: "cl-uuid", clientId: "wlzc_abc", clientName: "Claude", redirectUris: [] },
      userId: "u-1", teamId: "t-1", organizationId: "o-1", scopes: ["read"],
      redirectUri: "https://claude.ai/cb", codeChallenge: CHALLENGE,
    });
    expect(code).toMatch(/^wlz_ac_/);
    const insert = mockedDb.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO mcp_authorization_codes"));
    expect(insert?.[1]).toEqual(expect.arrayContaining([hashToken(code), CHALLENGE, getResourceUrl()]));
    expect(JSON.stringify(mockedDb.query.mock.calls)).not.toContain(code);
  });

  it("revokes by hash, scoped to the client when given", async () => {
    await revokeToken("wlz_at_x", "wlzc_abc");
    expect(mockedDb.query).toHaveBeenCalledWith(expect.stringContaining("SET revoked_at = NOW()"), [hashToken("wlz_at_x"), "wlzc_abc"]);
    await revokeToken("wlz_at_x");
    expect(mockedDb.query).toHaveBeenLastCalledWith(expect.any(String), [hashToken("wlz_at_x"), null]);
  });
});
