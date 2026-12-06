import { createHash, randomBytes } from "crypto";

export const ACCESS_TOKEN_PREFIX = "wlz_at_";
export const REFRESH_TOKEN_PREFIX = "wlz_rt_";

export const generateToken = (prefix: string): string => prefix + randomBytes(32).toString("base64url");

// Tokens carry 256 bits of entropy, so a plain SHA-256 is enough for storage and lookup.
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export const readBearerToken = (header: string | undefined): string | null => {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return match ? match[1] : null;
};
