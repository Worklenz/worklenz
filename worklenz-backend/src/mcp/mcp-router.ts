import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { mcpBearerAuth } from "../middlewares/mcp-bearer-auth";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { log_error } from "../shared/utils";
import { createApiClient } from "./api-client";
import { recordToolCall } from "./audit";
import { createMcpCors, getInternalApiUrl, getResourceMetadataUrl } from "./config";
import { checkRateLimit } from "./rate-limit";
import { createMcpServer } from "./server";
import { TOOL_SCOPES } from "./tools";
import { readBearerToken } from "./tokens";
import { McpScope } from "./types";

const MAX_BATCH_SIZE = 20;

const mcpRouter = express.Router();

const rpcError = (res: Response, status: number, message: string, headers: Record<string, string> = {}) => {
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  return res.status(status).json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });
};

mcpRouter.use(createMcpCors({
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Accept", "Mcp-Session-Id", "MCP-Protocol-Version", "Last-Event-ID"],
  exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate", "Retry-After"],
}));

mcpRouter.use(mcpBearerAuth);

// No usable token: point the client at the OAuth metadata so it can start the sign-in flow.
mcpRouter.use((req: Request, res: Response, next: NextFunction) => {
  if ((req as IWorkLenzRequest).mcpAuth) return next();
  return rpcError(res, 401, "Authentication required.", {
    "WWW-Authenticate": `Bearer resource_metadata="${getResourceMetadataUrl()}"`,
  });
});

// Coarse protection against request floods; the per-tool limits below are the product limits.
mcpRouter.use(rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as IWorkLenzRequest).mcpAuth?.connectionId ?? "anonymous",
}));

const requestedTools = (body: unknown): Array<{ name: string; scope: McpScope }> => {
  const messages = Array.isArray(body) ? body : [body];
  const calls: Array<{ name: string; scope: McpScope }> = [];
  for (const message of messages) {
    const { method, params } = (message ?? {}) as { method?: unknown; params?: { name?: unknown } };
    if (method === "tools/call" && typeof params?.name === "string" && TOOL_SCOPES[params.name]) {
      calls.push({ name: params.name, scope: TOOL_SCOPES[params.name] });
    }
  }
  return calls;
};

mcpRouter.post("/", async (req: Request, res: Response) => {
  const { mcpAuth } = req as IWorkLenzRequest;
  const accessToken = readBearerToken(req.headers.authorization);
  if (!mcpAuth || !accessToken) return rpcError(res, 401, "Authentication required.");

  if (Array.isArray(req.body) && req.body.length > MAX_BATCH_SIZE) {
    return rpcError(res, 400, `Send at most ${MAX_BATCH_SIZE} messages per request.`);
  }

  try {
    let onAudit: ((saved: boolean) => void) | undefined;
    const calls = requestedTools(req.body);
    if (calls.length) {
      const strictest: McpScope = calls.some((call) => call.scope === "write") ? "write" : "read";
      const limit = await checkRateLimit(mcpAuth, strictest, calls.length);
      if (!limit.allowed) {
        await Promise.all(calls.map((call) =>
          recordToolCall({ auth: mcpAuth, tool: call.name, scope: call.scope, result: "rate_limited", errorCode: "rate_limited" })));
        return rpcError(res, 429, `${limit.message} Retry in ${limit.retryAfterSeconds} seconds.`, {
          "Retry-After": String(limit.retryAfterSeconds),
        });
      }
      // The reservation stands in for these calls until they are logged. A client that disconnects
      // leaves them running, so it is released by their audit records, or by a completed response
      // for messages rejected before reaching a tool. A call that cannot be logged keeps it.
      let unlogged = calls.length;
      let auditFailed = false;
      const release = () => { if (!auditFailed && limit.allowed) limit.release?.(); };
      onAudit = (saved) => {
        if (!saved) auditFailed = true;
        else if (--unlogged === 0) release();
      };
      res.on("close", () => {
        if (res.writableFinished) release();
      });
    }

    const api = createApiClient(accessToken, getInternalApiUrl(req.socket.localPort));
    const server = createMcpServer({ auth: mcpAuth, api, onAudit });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    log_error(error);
    if (!res.headersSent) rpcError(res, 500, "Internal server error.");
  }
});

// Stateless server: there is no session to resume or end, and no server-initiated stream.
mcpRouter.all("/", (_req: Request, res: Response) =>
  rpcError(res, 405, "Method not allowed.", { Allow: "POST" }));

export default mcpRouter;
