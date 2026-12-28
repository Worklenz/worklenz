import { randomBytes, timingSafeEqual } from "crypto";
import cors from "cors";
import { getBaseUrl } from "../cron_jobs/helpers";
import { isProduction } from "../shared/utils";
import { PlanTier } from "../shared/entitlements/types";
import { McpScope } from "./types";

export const MCP_SCOPES: McpScope[] = ["read", "write"];

export const AUTH_CODE_TTL_SECONDS = 120;
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Removes trailing forward slashes in linear time to avoid regex backtracking on untrusted input. */
export const stripTrailingSlashes = (value: string): string => {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return value.slice(0, end);
};

const getNormalizedFrontendUrl = (): string => {
  const raw = process.env.FRONTEND_URL?.trim();
  if (raw && /^https?:\/\//i.test(raw)) return stripTrailingSlashes(raw);
  return stripTrailingSlashes(getBaseUrl());
};

export const getPublicBaseUrl = (): string =>
  stripTrailingSlashes(process.env.MCP_PUBLIC_URL?.trim() || getNormalizedFrontendUrl());
export const getResourceUrl = (): string => `${getPublicBaseUrl()}/mcp`;
export const getConsentUrl = (): string => `${getNormalizedFrontendUrl()}/worklenz/mcp/authorize`;
export const getResourceMetadataUrl = (): string => `${getPublicBaseUrl()}/.well-known/oauth-protected-resource`;

const DEFAULT_MCP_BROWSER_ORIGINS = [
  "https://claude.ai",
  "https://chatgpt.com",
  "https://chat.openai.com",
];

const parseAllowedOrigins = (): string[] => {
  const extra = [
    process.env.MCP_ALLOWED_ORIGINS,
    process.env.SERVER_CORS,
    process.env.FRONTEND_URL,
  ]
    .filter((v): v is string => Boolean(v))
    .flatMap((v) => v.split(","))
    .map((v) => stripTrailingSlashes(v.trim()))
    .filter(Boolean);

  return Array.from(new Set([...DEFAULT_MCP_BROWSER_ORIGINS, getNormalizedFrontendUrl(), getPublicBaseUrl(), ...extra]));
};

const isLocalhostOrigin = (origin: string): boolean => {
  try {
    const parsed = new URL(origin);
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
};

/** Cookie-less CORS middleware for MCP and OAuth endpoints used by native and browser-based MCP clients. */
export const createMcpCors = (options: { methods: string[]; allowedHeaders: string[]; exposedHeaders?: string[] }) => {
  const allowlist = parseAllowedOrigins();
  return cors({
    origin: (origin, callback) => {
      if (!isProduction() || !origin || isLocalhostOrigin(origin) || allowlist.includes(stripTrailingSlashes(origin))) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: false,
    methods: options.methods,
    allowedHeaders: options.allowedHeaders,
    exposedHeaders: options.exposedHeaders,
  });
};

export const RATE_LIMITS = { perTokenPerMinute: 120, writesPerTokenPerMinute: 60, perWorkspacePerDay: 2000 };

export const DAILY_LIMITS_BY_TIER: Record<PlanTier, number> = {
  free: 200,
  pro: 1000,
  business: 2000,
  enterprise: 2000,
};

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
  if (typeof value !== "string") return false;
  const candidate = Buffer.from(value, "utf8");
  const expected = Buffer.from(loopbackSecret, "utf8");
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
};
