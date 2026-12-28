import { createHash } from "crypto";

/**
 * The session a token from before sessions existed becomes: always the same one, so using the token again adds
 * no row, and ending that session ends the token too. Shaped as a name-based (version 5) UUID.
 */
export function legacySessionId(claims: { clientUserId?: string; iat?: number }): string {
  const bytes = createHash("sha256")
    .update(`client-portal-legacy-token:${claims.clientUserId}:${claims.iat ?? ""}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}
