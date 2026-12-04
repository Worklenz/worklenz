import { randomBytes, timingSafeEqual } from "crypto";
import { getBaseUrl } from "../cron_jobs/helpers";
import { McpScope } from "./types";

export const MCP_SCOPES: McpScope[] = ["read", "write"];

export const AUTH_CODE_TTL_SECONDS = 120;
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export const getPublicBaseUrl = (): string => (process.env.MCP_PUBLIC_URL || getBaseUrl()).replace(/\/+$/, "");
export const getResourceUrl = (): string => `${getPublicBaseUrl()}/mcp`;
export const getConsentUrl = (): string => `${getBaseUrl()}/worklenz/mcp/authorize`;
export const getResourceMetadataUrl = (): string => `${getPublicBaseUrl()}/.well-known/oauth-protected-resource`;

export const RATE_LIMITS = { perTokenPerMinute: 120, writesPerTokenPerMinute: 60, perWorkspacePerDay: 2000 };

// Tool calls reach the API through the server's own port. The secret exists only in this process,
// so only the server can mark a request as internal and skip the per-IP limiter.
export const MCP_LOOPBACK_HEADER = "x-mcp-loopback";
const loopbackSecret = randomBytes(32).toString("hex");

export const getLoopbackSecret = (): string => loopbackSecret;
// Defaults to the port the MCP request arrived on, so it always matches the running server.
export const getInternalApiUrl = (localPort?: number): string =>
  process.env.MCP_INTERNAL_API_URL || `http://127.0.0.1:${localPort || process.env.PORT || 3000}`;

export const isMcpLoopbackRequest = (headers: Record<string, unknown>): boolean => {
  const value = headers[MCP_LOOPBACK_HEADER];
  if (typeof value !== "string" || value.length !== loopbackSecret.length) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(loopbackSecret));
};
