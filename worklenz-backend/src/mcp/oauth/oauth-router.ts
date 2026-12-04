import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { log_error } from "../../shared/utils";
import { MCP_SCOPES, getConsentUrl, getPublicBaseUrl, getResourceUrl } from "../config";
import {
  OAuthError,
  exchangeAuthorizationCode,
  findClient,
  refreshTokens,
  registerClient,
  revokeToken,
} from "./service";
import { asString, buildRedirect, validateAuthorizeRequest, validateRegistration } from "./validation";

const oauthRouter = express.Router();

// Public endpoints used by MCP clients, including browser-based ones. No cookies are involved.
oauthRouter.use(["/.well-known", "/oauth"], cors({
  origin: "*",
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "MCP-Protocol-Version"],
}));

const limiter = (windowMs: number, max: number) =>
  rateLimit({ windowMs, max, standardHeaders: true, legacyHeaders: false });

const sendError = (res: Response, error: OAuthError) => {
  res.setHeader("Cache-Control", "no-store");
  return res.status(error.status).json({ error: error.error, error_description: error.description });
};

const handle = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch((error) => {
      if (error instanceof OAuthError) return sendError(res, error);
      log_error(error);
      return next(error);
    });
  };

const protectedResource = (_req: Request, res: Response) =>
  res.json({
    resource: getResourceUrl(),
    authorization_servers: [getPublicBaseUrl()],
    scopes_supported: MCP_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "Worklenz",
  });

oauthRouter.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], protectedResource);

oauthRouter.get("/.well-known/oauth-authorization-server", (_req, res) => {
  const base = getPublicBaseUrl();
  res.json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: MCP_SCOPES,
    authorization_response_iss_parameter_supported: true,
  });
});

oauthRouter.post("/oauth/register", limiter(60 * 60 * 1000, 30), handle(async (req, res) => {
  const parsed = validateRegistration(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error, error_description: parsed.description });

  const client = await registerClient(parsed.value);
  return res.status(201).json({
    client_id: client.clientId,
    client_name: client.clientName,
    redirect_uris: client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    client_id_issued_at: Math.floor(Date.now() / 1000),
  });
}));

// Validates the request, then hands the user to the web app's consent screen (which needs their login).
oauthRouter.get("/oauth/authorize", limiter(60 * 1000, 60), handle(async (req, res) => {
  const query = req.query as Record<string, unknown>;
  const client = await findClient(asString(query.client_id));
  const result = validateAuthorizeRequest(query, client, getResourceUrl());

  if (!result.ok) {
    if (!result.redirectable || !client) {
      return res.status(400).json({ error: result.error, error_description: result.description });
    }
    return res.redirect(302, buildRedirect(asString(query.redirect_uri) as string, {
      error: result.error, error_description: result.description, state: result.state, iss: getPublicBaseUrl(),
    }));
  }

  const consent = new URL(getConsentUrl());
  for (const key of ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "scope", "state", "resource"]) {
    const value = asString(query[key]);
    if (value !== undefined) consent.searchParams.set(key, value);
  }
  return res.redirect(302, consent.toString());
}));

oauthRouter.post("/oauth/token", limiter(60 * 1000, 60), handle(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");

  const clientId = asString(body.client_id);
  if (!clientId) throw new OAuthError("invalid_request", "client_id is required.");

  const grantType = asString(body.grant_type);
  if (grantType === "authorization_code") {
    const code = asString(body.code);
    const redirectUri = asString(body.redirect_uri);
    if (!code || !redirectUri) throw new OAuthError("invalid_request", "code and redirect_uri are required.");
    return res.json(await exchangeAuthorizationCode({
      code, clientId, redirectUri, codeVerifier: asString(body.code_verifier), resource: asString(body.resource),
    }));
  }
  if (grantType === "refresh_token") {
    const refreshToken = asString(body.refresh_token);
    if (!refreshToken) throw new OAuthError("invalid_request", "refresh_token is required.");
    return res.json(await refreshTokens({ refreshToken, clientId, scope: asString(body.scope) }));
  }
  throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
}));

oauthRouter.post("/oauth/revoke", limiter(60 * 1000, 60), handle(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const token = asString(body.token);
  if (token) await revokeToken(token, asString(body.client_id));
  return res.status(200).send();
}));

export default oauthRouter;
