import { createHash, timingSafeEqual } from "crypto";
import { MCP_SCOPES, stripTrailingSlashes } from "../config";
import { McpScope } from "../types";

const BLOCKED_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:", "ftp:"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PKCE_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
const MAX_REDIRECT_URIS = 10;
const MAX_STATE_LENGTH = 2048;

export interface IOAuthError {
  error: string;
  description: string;
}

export const asString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const isControlChar = (char: string): boolean => {
  const code = char.charCodeAt(0);
  return code <= 0x1f || code === 0x7f;
};

/** https, loopback http (native apps) and private-use schemes (e.g. cursor://) are allowed. */
export const isValidRedirectUri = (value: unknown): value is string => {
  if (typeof value !== "string" || !value || value.length > 2000 || /\s/.test(value) || [...value].some(isControlChar)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || BLOCKED_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === "https:") return !!url.hostname && !url.username && !url.password;
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password;
  return true;
};

/** What the consent screen shows so users can spot a look-alike client. */
export const describeRedirect = (uri: string): string => {
  const url = new URL(uri);
  if (url.protocol === "https:") return url.hostname;
  if (url.protocol === "http:") return "localhost";
  return url.protocol;
};

/** Empty means read-only. Write implies read. Returns null when any scope is unknown. */
export const parseScopes = (raw: string | undefined): McpScope[] | null => {
  const requested = (raw ?? "").split(/\s+/).filter(Boolean);
  if (!requested.length) return ["read"];
  if (requested.some((scope) => !MCP_SCOPES.includes(scope as McpScope))) return null;
  const scopes = new Set(requested as McpScope[]);
  if (scopes.has("write")) scopes.add("read");
  return MCP_SCOPES.filter((scope) => scopes.has(scope));
};

export const isValidCodeChallenge = (value: unknown): value is string => typeof value === "string" && PKCE_PATTERN.test(value);

export const verifyPkce = (verifier: string | undefined, challenge: string): boolean => {
  if (!verifier || !PKCE_PATTERN.test(verifier)) return false;
  const expected = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const actual = Buffer.from(challenge);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

export interface IAuthorizeParams {
  clientId: string;
  redirectUri: string;
  scopes: McpScope[];
  codeChallenge: string;
  state?: string;
}

export type AuthorizeResult =
  | { ok: true; params: IAuthorizeParams }
  | { ok: false; redirectable: boolean; error: string; description: string; state?: string };

/**
 * Validates an authorization request against a registered client. The redirect URI is checked first:
 * until it matches exactly, no error may be sent back to it.
 */
export const validateAuthorizeRequest = (
  query: Record<string, unknown>,
  client: { clientId: string; redirectUris: string[] } | null,
  resourceUrl: string
): AuthorizeResult => {
  const redirectUri = asString(query.redirect_uri);
  const state = asString(query.state);
  const fail = (error: string, description: string, redirectable = true): AuthorizeResult =>
    ({ ok: false, redirectable, error, description, state });

  if (!client) return fail("invalid_client", "Unknown client_id.", false);
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return fail("invalid_request", "redirect_uri does not match a registered redirect URI.", false);
  }
  if (state !== undefined && state.length > MAX_STATE_LENGTH) return fail("invalid_request", "state is too long.");
  if (asString(query.response_type) !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");

  const codeChallenge = asString(query.code_challenge);
  if (!isValidCodeChallenge(codeChallenge)) return fail("invalid_request", "A valid PKCE code_challenge is required.");
  if (asString(query.code_challenge_method) !== "S256") return fail("invalid_request", "code_challenge_method must be S256.");

  const scopes = parseScopes(asString(query.scope));
  if (!scopes) return fail("invalid_scope", "Unsupported scope. Use read and/or write.");

  const resource = asString(query.resource);
  if (resource !== undefined && stripTrailingSlashes(resource) !== resourceUrl) {
    return fail("invalid_target", "resource does not identify this server.");
  }

  return { ok: true, params: { clientId: client.clientId, redirectUri, scopes, codeChallenge, state } };
};

export const buildRedirect = (redirectUri: string, params: Record<string, string | undefined>): string => {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
};

export interface IClientRegistration {
  clientName: string;
  redirectUris: string[];
}

export const validateRegistration = (body: unknown): { ok: true; value: IClientRegistration } | ({ ok: false } & IOAuthError) => {
  const fail = (error: string, description: string) => ({ ok: false as const, error, description });
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("invalid_client_metadata", "Request body must be a JSON object.");

  const { redirect_uris: uris, client_name: name, grant_types: grants } = body as Record<string, unknown>;
  if (!Array.isArray(uris) || !uris.length || uris.length > MAX_REDIRECT_URIS) {
    return fail("invalid_redirect_uri", `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} URIs.`);
  }
  if (!uris.every(isValidRedirectUri)) {
    return fail("invalid_redirect_uri", "Redirect URIs must be https, loopback http, or a custom app scheme, with no fragment.");
  }
  if (grants !== undefined) {
    const allowed = ["authorization_code", "refresh_token"];
    if (!Array.isArray(grants) || !grants.includes("authorization_code") || grants.some((g) => !allowed.includes(g as string))) {
      return fail("invalid_client_metadata", "grant_types must include authorization_code and may only add refresh_token.");
    }
  }
  if (name !== undefined && typeof name !== "string") return fail("invalid_client_metadata", "client_name must be a string.");

  const clientName = [...(name ?? "")].filter((char) => !isControlChar(char)).join("").trim().slice(0, 100) || "MCP client";
  return { ok: true, value: { clientName, redirectUris: [...new Set(uris as string[])] } };
};
