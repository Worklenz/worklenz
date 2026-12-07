import db from "../config/db";
import { loadClientSubject } from "../services/client-portal-v2/subject";
import TokenService from "../services/token-service";

/**
 * Verifies a Client Portal token (rejects on infrastructure errors) presented in the Socket.IO handshake. Applies the same checks the
 * HTTP client middleware and the client-portal room join make: a valid signature, an identified
 * contact, current organization access and an active subject.
 */
export async function isValidClientHandshakeToken(token: unknown): Promise<boolean> {
  if (typeof token !== "string" || !token) return false;

  let payload: ReturnType<typeof TokenService.verifyClientToken>;
  try {
    payload = TokenService.verifyClientToken(token);
  } catch {
    return false; // malformed or expired token
  }
  if (!payload?.clientId || !payload.organizationId || !payload.clientUserId) return false;

  // Database failures are not credential failures: they propagate so the caller can log them.
  if (!(await TokenService.hasOrganizationAccess(payload.clientUserId, payload.organizationId))) return false;
  const subject = await loadClientSubject(db, {
    clientUserId: payload.clientUserId,
    clientId: payload.clientId,
    teamId: payload.organizationId,
    requirePortalAccess: true,
  });
  return !!subject?.contactId;
}
