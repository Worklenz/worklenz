import { acceptInviteWhileSignedIn, requestSignInCode, verifySignInCode } from "../../../services/client-portal-v2/sign-in.service";
import { PortalError } from "../../../services/client-portal-v2/errors";
import { consumeMagicLink, inspectMagicLink } from "../../../services/client-portal-v2/magic-links.service";
import {
  assertEmailCodeSession,
  endAllSessions,
  endSession,
  listSessions,
} from "../../../services/client-portal-v2/sessions.service";
import { withTransaction } from "../../../services/client-contacts-service";
import { IO } from "../../../shared/io";
import {
  disconnectClientLoginSockets,
  disconnectClientSessionSockets,
} from "../../../socket.io/client-portal-room";
import db from "../../../config/db";
import { IWorkLenzRequest } from "../../../interfaces/worklenz-request";
import { AuthenticatedClientRequest } from "../../../middlewares/client-auth-middleware";
import { asString, bodyOf, ok, portalHandler, uuidParam } from "./portal-http";

type ClientRequest = Pick<AuthenticatedClientRequest, "clientUserId" | "clientEmail" | "clientSession" | "clientTokenClaims">;

/** What `authenticateClient` attached; the shared handler type only knows staff requests. */
const clientOf = (req: IWorkLenzRequest): ClientRequest => req as unknown as ClientRequest;

const signedIn = (req: IWorkLenzRequest) => {
  const { clientUserId, clientSession } = clientOf(req);
  if (!clientUserId) throw new PortalError(401, "Please sign in again.", "SESSION_INVALID");
  return { clientUserId, clientSession };
};

/**
 * Client sign-in with a one-time emailed code or a link a team member shared, and the devices signed in.
 * The code and link routes are public: the caller has no token yet.
 * Bodies and responses are camelCase like the rest of the client API.
 */
export default class ClientSignInController {
  /** Sends a code to the address in the invitation link (`inviteToken`) or to the typed `email`. */
  static requestCode = portalHandler("Failed to send the sign-in code", async (req, res) => {
    const body = bodyOf(req);
    const result = await requestSignInCode({
      email: asString(body.email),
      inviteToken: asString(body.inviteToken),
      ip: req.ip ?? null,
    });

    ok(
      res,
      {
        email: result.email,
        maskedEmail: result.masked_email,
        expiresInSeconds: result.expires_in_seconds,
        resendAfterSeconds: result.resend_after_seconds,
        organizationName: result.organization_name,
      },
      "If this email has portal access, a sign-in code is on its way."
    );
  });

  /** Checks the code and answers with the same session body the old password sign-in did. */
  static verifyCode = portalHandler("Failed to sign in", async (req, res) => {
    const body = bodyOf(req);
    const session = await verifySignInCode({
      email: asString(body.email) ?? "",
      code: asString(body.code) ?? "",
      userAgent: req.headers["user-agent"],
    });

    ok(res, session, "Login successful");
  });

  /**
   * Accepts an invitation link for someone who is already signed in: no code. Authenticated like the
   * rest of the client API, and the invitation must be for the address the session belongs to.
   */
  static acceptInvite = portalHandler("Failed to accept the invitation", async (req, res) => {
    const body = bodyOf(req);
    const { clientUserId, clientEmail, clientSession, clientTokenClaims } = clientOf(req);
    const inviteToken = asString(body.inviteToken);
    if (!clientUserId || !clientEmail || !inviteToken) {
      throw new PortalError(400, "An invitation link is required.", "LINK_INVALID");
    }

    const joined = await acceptInviteWhileSignedIn({
      clientUserId,
      sessionEmail: clientEmail,
      inviteToken,
      session: clientSession ?? null,
      claims: clientTokenClaims,
      userAgent: req.headers["user-agent"],
    });
    ok(res, joined, "Invitation accepted");
  });

  /** Says what a shared link opens and for whom, without using it up. Every dead link looks the same. */
  static inspectLink = portalHandler("Failed to open the link", async (req, res) => {
    ok(res, await inspectMagicLink(asString(bodyOf(req).token) ?? ""));
  });

  /** Uses a shared link up and signs its contact in. Same session body as `verifyCode`, plus the target. */
  static consumeLink = portalHandler("Failed to sign in", async (req, res) => {
    const token = asString(bodyOf(req).token) ?? "";
    ok(res, await consumeMagicLink({ token, userAgent: req.headers["user-agent"] }), "Login successful");
  });

  /** The person's signed-in devices. */
  static sessions = portalHandler("Failed to load your devices", async (req, res) => {
    const { clientUserId, clientSession } = signedIn(req);
    ok(res, { sessions: await listSessions(db, { clientUserId, current: clientSession ?? null }) });
  });

  /** Signs one device out. Ending another device needs an email-code session. */
  static endSession = portalHandler("Failed to sign the device out", async (req, res) => {
    const { clientUserId, clientSession } = signedIn(req);
    const sessionId = uuidParam(req, "sessionId");
    if (sessionId !== clientSession?.id) assertEmailCodeSession(clientSession?.authMethod);
    await endSession(db, clientUserId, sessionId);
    disconnectClientSessionSockets(IO.getInstance(), sessionId);
    ok(res, null, "Signed out");
  });

  static endAllSessions = portalHandler("Failed to sign your devices out", async (req, res) => {
    const { clientUserId, clientSession } = signedIn(req);
    assertEmailCodeSession(clientSession?.authMethod);
    const endedSessionIds = await withTransaction(tx => endAllSessions(tx, clientUserId));
    // Only what was ended: a device that signed in again just now keeps its connection.
    disconnectClientSessionSockets(IO.getInstance(), endedSessionIds);
    disconnectClientLoginSockets(IO.getInstance(), clientUserId);
    ok(res, null, "Signed out everywhere");
  });
}
