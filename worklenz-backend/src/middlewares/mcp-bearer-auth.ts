import { NextFunction, Request, RequestHandler, Response } from "express";
import db from "../config/db";
import { deserialize, deserializeInTeam } from "../passport/deserialize";
import { IPassportSession } from "../interfaces/passport-session";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { ServerResponse } from "../models/server-response";
import { findMcpRoute } from "../mcp/route-allowlist";
import { ACCESS_TOKEN_PREFIX, hashToken, readBearerToken } from "../mcp/tokens";
import { PUBLIC_API_KEY_PREFIX } from "../public-api/config";
import { getResourceMetadataUrl, isMcpLoopbackRequest } from "../mcp/config";
import { checkRateLimit } from "../mcp/rate-limit";
import { recordToolCall } from "../mcp/audit";
import { IMcpAuth, McpScope } from "../mcp/types";
import { canUseFeature } from "../shared/entitlements/gates";
import { log_error } from "../shared/utils";

interface IConnectionRow {
  id: string;
  user_id: string;
  team_id: string;
  organization_id: string;
  scopes: McpScope[];
  client_name: string;
}

const deny = (res: Response, status: number, message: string, code: string, authError?: string) => {
  if (authError) {
    res.setHeader("WWW-Authenticate", `Bearer error="${authError}", resource_metadata="${getResourceMetadataUrl()}"`);
  }
  return res.status(status).send(new ServerResponse(false, { code }, message));
};

const loadSessionUser = (userId: string, teamId?: string) =>
  new Promise<IPassportSession | null>((resolve, reject) => {
    const done = (error: unknown, user: IPassportSession | null) => (error ? reject(error) : resolve(user));
    void (teamId ? deserializeInTeam({ id: userId }, teamId, done) : deserialize({ id: userId }, done));
  });

/**
 * Authenticates requests that carry an MCP access token (Bearer wlz_at_...). Requests without one
 * fall through to the normal session flow untouched. Runs before the session middleware so MCP
 * calls never create a session row.
 */
export const mcpBearerAuth = async (req: Request, res: Response, next: NextFunction) => {
  const token = readBearerToken(req.headers.authorization);
  if (!token) return next();
  if (token.startsWith(PUBLIC_API_KEY_PREFIX)) {
    return deny(res, 401, "API keys are only accepted on /v1 endpoints.", "invalid_token");
  }
  if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return next();

  try {
    const result = await db.query(
      `SELECT c.id, c.user_id, c.team_id, c.organization_id, c.scopes, cl.client_name
         FROM mcp_connections c
         JOIN mcp_oauth_clients cl ON cl.id = c.client_id
         JOIN team_members tm ON tm.user_id = c.user_id AND tm.team_id = c.team_id AND tm.active IS TRUE
        WHERE c.access_token_hash = $1
          AND c.revoked_at IS NULL
          AND c.access_token_expires_at > NOW()`,
      [hashToken(token)]
    );
    const connection = result.rows[0] as IConnectionRow | undefined;
    if (!connection) return deny(res, 401, "Invalid or expired access token.", "invalid_token", "invalid_token");

    const route = findMcpRoute(req.method, req.originalUrl);
    if (!route) return deny(res, 403, "This endpoint is not available to MCP connections.", "route_not_allowed");
    if (!connection.scopes.includes(route.scope)) {
      return deny(res, 403, `This connection does not have the "${route.scope}" scope.`, "insufficient_scope", "insufficient_scope");
    }

    let user = await loadSessionUser(connection.user_id);
    // The connection stays in its own workspace while the user works in another one. Membership
    // was checked by the token lookup above.
    if (user && user.team_id !== connection.team_id) {
      user = await loadSessionUser(connection.user_id, connection.team_id);
    }
    if (!user) return deny(res, 401, "Invalid or expired access token.", "invalid_token", "invalid_token");

    if (user.team_id !== connection.team_id) {
      return deny(
        res, 403,
        "Could not open the workspace this connection belongs to. Reconnect to continue.",
        "workspace_mismatch"
      );
    }

    if (user.is_guest) return deny(res, 403, "Guests cannot use MCP connections.", "guest_not_allowed");

    if (!canUseFeature(user, "mcp_hosted")) {
      return deny(res, 403, "Hosted MCP requires a Business plan.", "plan_required");
    }

    const mcpAuth: IMcpAuth = {
      connectionId: connection.id,
      userId: connection.user_id,
      teamId: connection.team_id,
      organizationId: connection.organization_id,
      scopes: connection.scopes,
      clientName: connection.client_name,
    };

    (req as IWorkLenzRequest).user = user;
    (req as IWorkLenzRequest).mcpAuth = mcpAuth;
    (req as IWorkLenzRequest).tokenAuth = {
      kind: "mcp",
      teamId: mcpAuth.teamId,
      organizationId: mcpAuth.organizationId,
      userId: mcpAuth.userId,
      scopes: mcpAuth.scopes,
    };

    // Direct /api/v1/* calls with an MCP bearer token (outside internal /mcp loopback) must
    // still enforce the per-token/per-workspace rate limits and write audit records.
    const isDirectApiCall = !req.originalUrl.split("?")[0].replace(/\/+$/, "").endsWith("/mcp")
      && !isMcpLoopbackRequest(req.headers);

    if (isDirectApiCall) {
      const toolName = `api:${req.method.toUpperCase()} ${req.path}`;
      const limit = await checkRateLimit(mcpAuth, route.scope);
      if (!limit.allowed) {
        res.setHeader("Retry-After", String(limit.retryAfterSeconds));
        void recordToolCall({ auth: mcpAuth, tool: toolName, scope: route.scope, result: "rate_limited" });
        return deny(res, 429, limit.message, "rate_limited");
      }

      const release = () => limit.allowed && limit.release?.();
      const startedAt = Date.now();
      if (typeof res.on === "function") {
        let logged = false;
        // A client that disconnects early is still counted: the handler may be running.
        const logCall = () => {
          if (logged) return;
          logged = true;
          const completed = res.writableFinished;
          const failed = res.statusCode >= 400;
          void recordToolCall({
            auth: mcpAuth,
            tool: toolName,
            scope: route.scope,
            result: completed && !failed ? "success" : "error",
            errorCode: !completed ? "aborted" : failed ? String(res.statusCode) : undefined,
            durationMs: Date.now() - startedAt,
          }).then((saved) => {
            // An unlogged call stays counted by its reservation.
            if (saved) release();
          });
        };
        res.on("finish", logCall);
        res.on("close", logCall);
        // Already disconnected while the token was being checked, so neither event will fire.
        if (res.destroyed) logCall();
      } else {
        release();
      }
    }

    void db
      .query(
        `UPDATE mcp_connections SET last_used_at = NOW()
          WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '1 minute')`,
        [connection.id]
      )
      .catch(log_error);

    return next();
  } catch (error) {
    log_error(error);
    return deny(res, 500, "Could not verify the access token.", "server_error");
  }
};

/** Skips session-based middleware (session store, passport.session) for MCP-authenticated requests. */
export const skipForMcp = (handler: RequestHandler): RequestHandler =>
  (req, res, next) => ((req as IWorkLenzRequest).mcpAuth ? next() : handler(req, res, next));
