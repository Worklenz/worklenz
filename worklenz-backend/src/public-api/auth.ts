import { NextFunction, Request, Response } from "express";
import db from "../config/db";
import { IPassportSession } from "../interfaces/passport-session";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { ACCESS_TOKEN_PREFIX, hashToken, readBearerToken } from "../mcp/tokens";
import { deserialize, deserializeInTeam } from "../passport/deserialize";
import { canUseFeature } from "../shared/entitlements/gates";
import { log_error } from "../shared/utils";
import { PUBLIC_API_KEY_PREFIX, PublicApiScope } from "./config";
import { ensurePublicApiRequestId, sendPublicApiError } from "./errors";
import { checkPublicApiRateLimit } from "./rate-limit";
import { IPublicApiAuth } from "./types";
import { recordPublicApiUsage } from "./usage-log";

interface IApiKeyRow {
  id: string;
  user_id: string;
  team_id: string;
  organization_id: string;
  name: string;
  key_prefix: string;
  scopes: PublicApiScope[];
}

const loadSessionUser = (userId: string, teamId?: string) =>
  new Promise<IPassportSession | null>((resolve, reject) => {
    const done = (error: unknown, user: IPassportSession | null) => (error ? reject(error) : resolve(user));
    void (teamId ? deserializeInTeam({ id: userId }, teamId, done) : deserialize({ id: userId }, done));
  });

const isWriteMethod = (method: string): boolean => {
  const upper = method.toUpperCase();
  return upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS";
};

const resolveEndpointPattern = (req: Request): string => {
  const base = req.baseUrl || "/v1";
  const routePath = req.route?.path;
  if (typeof routePath === "string") {
    return `${base}${routePath === "/" ? "" : routePath}`;
  }
  return `${base}/unmatched`;
};

/**
 * Authenticates Public API (/v1) requests strictly via Authorization: Bearer wlz_pat_...
 * Never reads cookies, refuses MCP tokens (wlz_at_), loads the user in the key's own team
 * without switching their active team, and enforces rate limits and usage logging.
 */
export const publicApiAuth = async (req: Request, res: Response, next: NextFunction) => {
  const requestId = ensurePublicApiRequestId(req, res);
  const startedAt = Date.now();
  const token = readBearerToken(req.headers.authorization);

  if (!token) {
    return sendPublicApiError(req, res, 401, "unauthorized", "API key required in Authorization header.");
  }

  if (token.startsWith(ACCESS_TOKEN_PREFIX)) {
    return sendPublicApiError(req, res, 401, "unauthorized", "MCP tokens cannot be used on /v1 endpoints.");
  }

  if (!token.startsWith(PUBLIC_API_KEY_PREFIX)) {
    return sendPublicApiError(req, res, 401, "unauthorized", "Invalid API key.");
  }

  try {
    const result = await db.query(
      `SELECT k.id, k.user_id, k.team_id, k.organization_id, k.name, k.key_prefix, k.scopes
         FROM api_keys k
         JOIN team_members tm ON tm.user_id = k.user_id AND tm.team_id = k.team_id AND tm.active IS TRUE
        WHERE k.key_hash = $1
          AND k.revoked_at IS NULL
          AND (k.expires_at IS NULL OR k.expires_at > NOW())`,
      [hashToken(token)]
    );

    const keyRow = result.rows[0] as IApiKeyRow | undefined;
    if (!keyRow) {
      return sendPublicApiError(req, res, 401, "unauthorized", "Invalid, expired, or revoked API key.");
    }

    let user = await loadSessionUser(keyRow.user_id);
    if (user && user.team_id !== keyRow.team_id) {
      user = await loadSessionUser(keyRow.user_id, keyRow.team_id);
    }
    if (!user) {
      return sendPublicApiError(req, res, 401, "unauthorized", "Invalid, expired, or revoked API key.");
    }

    if (user.team_id !== keyRow.team_id) {
      return sendPublicApiError(req, res, 403, "forbidden", "Could not load the team for this API key.");
    }

    if (user.is_guest) {
      return sendPublicApiError(req, res, 403, "guest_not_allowed", "Guests cannot use API keys.");
    }

    if (!canUseFeature(user, "public_api")) {
      return sendPublicApiError(req, res, 403, "plan_required", "Your plan does not include Public API access.");
    }

    const auth: IPublicApiAuth = {
      apiKeyId: keyRow.id,
      userId: keyRow.user_id,
      teamId: keyRow.team_id,
      organizationId: keyRow.organization_id,
      scopes: keyRow.scopes,
      keyName: keyRow.name,
      keyPrefix: keyRow.key_prefix,
    };

    const wReq = req as IWorkLenzRequest;
    wReq.user = user;
    wReq.publicApiAuth = auth;
    wReq.tokenAuth = {
      kind: "public_api",
      teamId: auth.teamId,
      organizationId: auth.organizationId,
      userId: auth.userId,
      scopes: auth.scopes,
    };

    const attachUsageLogger = () => {
      if (typeof res.on !== "function") return;
      let logged = false;
      const logUsage = () => {
        if (logged) return;
        logged = true;
        void recordPublicApiUsage({
          auth,
          method: req.method,
          endpoint: resolveEndpointPattern(req),
          statusCode: res.statusCode,
          durationMs: Date.now() - startedAt,
          requestId,
        });
      };
      res.on("finish", logUsage);
      res.on("close", logUsage);
    };

    const rateResult = await checkPublicApiRateLimit(auth, user.entitlements?.tier, isWriteMethod(req.method));
    if (!rateResult.allowed) {
      void recordPublicApiUsage({
        auth,
        method: req.method,
        endpoint: resolveEndpointPattern(req),
        statusCode: 429,
        durationMs: Date.now() - startedAt,
        requestId,
      });
      return sendPublicApiError(req, res, 429, "rate_limited", rateResult.message, {
        "Retry-After": String(rateResult.retryAfterSeconds),
      });
    }

    attachUsageLogger();

    void db
      .query(
        `UPDATE api_keys
            SET last_used_at = NOW()
          WHERE id = $1
            AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '1 minute')`,
        [keyRow.id]
      )
      .catch(log_error);

    return next();
  } catch (error) {
    log_error(error);
    return sendPublicApiError(req, res, 500, "internal_error", "Internal server error.");
  }
};

export const requirePublicApiScope = (scope: PublicApiScope) =>
  (req: Request, res: Response, next: NextFunction) => {
    const auth = (req as IWorkLenzRequest).publicApiAuth;
    if (!auth) {
      return sendPublicApiError(req, res, 401, "unauthorized", "Authentication required.");
    }
    if (!auth.scopes.includes(scope)) {
      return sendPublicApiError(
        req,
        res,
        403,
        "insufficient_scope",
        `This API key does not have the "${scope}" scope.`
      );
    }
    return next();
  };
