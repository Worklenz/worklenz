process.env.FRONTEND_URL = "app.example.com";
process.env.NODE_ENV = "test";
delete process.env.MCP_PUBLIC_URL;

import { getResourceUrl } from "../mcp/config";
import {
  buildRedirect,
  describeRedirect,
  isValidRedirectUri,
  parseScopes,
  validateAuthorizeRequest,
  validateRegistration,
  verifyPkce,
} from "../mcp/oauth/validation";

// RFC 7636 appendix B test vector
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

const client = { clientId: "wlzc_abc", redirectUris: ["https://claude.ai/api/mcp/auth_callback", "http://127.0.0.1:8123/cb"] };
const validQuery = (overrides: Record<string, unknown> = {}) => ({
  client_id: "wlzc_abc",
  redirect_uri: "https://claude.ai/api/mcp/auth_callback",
  response_type: "code",
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  state: "xyz",
  ...overrides,
});
const validate = (query: Record<string, unknown>, c: typeof client | null = client) =>
  validateAuthorizeRequest(query, c, getResourceUrl());

describe("redirect URIs", () => {
  it("accepts https, loopback http and custom app schemes", () => {
    for (const uri of [
      "https://claude.ai/cb",
      "http://localhost:3000/cb",
      "http://127.0.0.1:5555/cb",
      "http://[::1]:5555/cb",
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "com.example.app:/cb",
    ]) {
      expect(isValidRedirectUri(uri)).toBe(true);
    }
  });

  it("rejects insecure, dangerous and malformed URIs", () => {
    for (const uri of [
      "http://evil.example.com/cb",
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "https://user:pass@example.com/cb",
      "https://example.com/cb#frag",
      "https://exa mple.com/cb",
      "not a url",
      "",
      42,
      null,
      "https://example.com/" + "a".repeat(2000),
    ]) {
      expect(isValidRedirectUri(uri)).toBe(false);
    }
  });

  it("describes the destination for the consent screen", () => {
    expect(describeRedirect("https://claude.ai/cb")).toBe("claude.ai");
    expect(describeRedirect("http://127.0.0.1:9/cb")).toBe("localhost");
    expect(describeRedirect("cursor://x/y")).toBe("cursor:");
  });
});

describe("scopes", () => {
  it("defaults to read-only and lets write imply read", () => {
    expect(parseScopes(undefined)).toEqual(["read"]);
    expect(parseScopes("")).toEqual(["read"]);
    expect(parseScopes("read")).toEqual(["read"]);
    expect(parseScopes("write")).toEqual(["read", "write"]);
    expect(parseScopes("write read read")).toEqual(["read", "write"]);
  });

  it("rejects unknown scopes", () => {
    expect(parseScopes("read admin")).toBeNull();
    expect(parseScopes("*")).toBeNull();
  });
});

describe("PKCE", () => {
  it("verifies the RFC 7636 test vector", () => {
    expect(verifyPkce(VERIFIER, CHALLENGE)).toBe(true);
  });

  it("rejects wrong, missing and malformed verifiers", () => {
    expect(verifyPkce(VERIFIER + "x", CHALLENGE)).toBe(false);
    expect(verifyPkce(undefined, CHALLENGE)).toBe(false);
    expect(verifyPkce("short", CHALLENGE)).toBe(false);
    expect(verifyPkce("a".repeat(43) + "!", CHALLENGE)).toBe(false);
  });
});

describe("validateAuthorizeRequest", () => {
  it("accepts a complete request and carries state through", () => {
    const result = validate(validQuery({ scope: "read write" }));
    expect(result).toEqual({
      ok: true,
      params: {
        clientId: "wlzc_abc",
        redirectUri: "https://claude.ai/api/mcp/auth_callback",
        scopes: ["read", "write"],
        codeChallenge: CHALLENGE,
        state: "xyz",
      },
    });
  });

  it("never redirects errors for an unknown client or unregistered redirect URI", () => {
    expect(validate(validQuery(), null)).toMatchObject({ ok: false, redirectable: false, error: "invalid_client" });
    for (const redirect_uri of ["https://evil.example.com/cb", "https://claude.ai/api/mcp/auth_callback/", undefined]) {
      expect(validate(validQuery({ redirect_uri }))).toMatchObject({ ok: false, redirectable: false, error: "invalid_request" });
    }
  });

  it("requires PKCE with S256", () => {
    expect(validate(validQuery({ code_challenge: undefined }))).toMatchObject({ ok: false, error: "invalid_request" });
    expect(validate(validQuery({ code_challenge: "short" }))).toMatchObject({ ok: false, error: "invalid_request" });
    expect(validate(validQuery({ code_challenge_method: "plain" }))).toMatchObject({ ok: false, error: "invalid_request" });
    expect(validate(validQuery({ code_challenge_method: undefined }))).toMatchObject({ ok: false, error: "invalid_request" });
  });

  it("only supports the code response type and known scopes", () => {
    expect(validate(validQuery({ response_type: "token" }))).toMatchObject({ ok: false, error: "unsupported_response_type" });
    expect(validate(validQuery({ scope: "read admin" }))).toMatchObject({ ok: false, error: "invalid_scope" });
  });

  it("returns redirectable errors with the state attached", () => {
    expect(validate(validQuery({ response_type: "token" }))).toMatchObject({ redirectable: true, state: "xyz" });
  });

  it("accepts only this server as the resource", () => {
    expect(validate(validQuery({ resource: getResourceUrl() })).ok).toBe(true);
    expect(validate(validQuery({ resource: getResourceUrl() + "/" })).ok).toBe(true);
    expect(validate(validQuery({ resource: "https://other.example.com/mcp" }))).toMatchObject({ ok: false, error: "invalid_target" });
  });

  it("treats repeated query parameters (arrays) as missing rather than picking one", () => {
    expect(validate(validQuery({ code_challenge: [CHALLENGE, CHALLENGE] }))).toMatchObject({ ok: false, error: "invalid_request" });
    expect(validate(validQuery({ redirect_uri: [client.redirectUris[0]] }))).toMatchObject({ ok: false, redirectable: false });
  });

  it("limits state length", () => {
    expect(validate(validQuery({ state: "s".repeat(2049) }))).toMatchObject({ ok: false, error: "invalid_request" });
  });
});

describe("buildRedirect", () => {
  it("adds parameters and keeps an existing query string", () => {
    const url = new URL(buildRedirect("https://claude.ai/cb?x=1", { code: "abc", state: "s", iss: "https://i", skipped: undefined }));
    expect(url.searchParams.get("x")).toBe("1");
    expect(url.searchParams.get("code")).toBe("abc");
    expect(url.searchParams.get("state")).toBe("s");
    expect(url.searchParams.has("skipped")).toBe(false);
  });

  it("works for custom schemes", () => {
    expect(buildRedirect("cursor://anysphere.cursor-mcp/oauth/callback", { code: "c" })).toContain("code=c");
  });
});

describe("validateRegistration", () => {
  it("accepts a normal registration and cleans the name", () => {
    const result = validateRegistration({
      client_name: "  Claude\u0000 Desktop  ",
      redirect_uris: ["https://claude.ai/cb", "https://claude.ai/cb", "http://localhost:1/cb"],
      grant_types: ["authorization_code", "refresh_token"],
    });
    expect(result).toEqual({
      ok: true,
      value: { clientName: "Claude Desktop", redirectUris: ["https://claude.ai/cb", "http://localhost:1/cb"] },
    });
  });

  it("defaults the name and truncates a long one", () => {
    expect(validateRegistration({ redirect_uris: ["https://a.example/cb"] })).toMatchObject({ value: { clientName: "MCP client" } });
    const long = validateRegistration({ client_name: "x".repeat(300), redirect_uris: ["https://a.example/cb"] });
    expect(long.ok && long.value.clientName.length).toBe(100);
  });

  it("rejects missing, excessive and unsafe redirect URIs", () => {
    for (const redirect_uris of [undefined, [], "https://a.example/cb", ["http://evil.example.com/cb"], ["javascript:alert(1)"],
      Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`)]) {
      expect(validateRegistration({ redirect_uris })).toMatchObject({ ok: false, error: "invalid_redirect_uri" });
    }
  });

  it("rejects unsupported grant types and non-object bodies", () => {
    expect(validateRegistration({ redirect_uris: ["https://a.example/cb"], grant_types: ["password"] }))
      .toMatchObject({ ok: false, error: "invalid_client_metadata" });
    expect(validateRegistration({ redirect_uris: ["https://a.example/cb"], grant_types: ["refresh_token"] }))
      .toMatchObject({ ok: false, error: "invalid_client_metadata" });
    for (const body of [null, "x", [], 5]) {
      expect(validateRegistration(body)).toMatchObject({ ok: false, error: "invalid_client_metadata" });
    }
  });
});
