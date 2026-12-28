import crypto from "crypto";
import db from "../../config/db";
import { getClientPortalBaseUrl } from "../../cron_jobs/helpers";
import { contactSeesBillingSql } from "../../shared/client-portal-permissions";
import { withTransaction } from "../client-contacts-service";
import TokenService from "../token-service";
import { recordAuditEvent } from "./audit.service";
import { PortalError } from "./errors";
import { startSession } from "./sessions.service";
import { ClientSession, buildClientSession } from "./sign-in.service";
import { CLIENT_PORTAL_ACCESS_ACTIVE_SQL } from "./subject";
import { Queryable } from "./types";

/**
 * Sign-in links a team member shares with one contact, usually over WhatsApp.
 *
 * A link works once, for 24 hours, for that contact at that client. Only a hash of the token is stored.
 * The token travels in the URL fragment, so it never reaches a server log or a link preview, and opening
 * the link only inspects it: the person taps "Continue as ..." to use it.
 *
 * Someone who has never signed in still needs an email code first, because holding a link does not prove
 * the address is theirs. Every kind of dead link gives the same answer.
 */

export const LINK_TARGET_TYPES = ["approval", "change_request", "invoice", "thread", "project"] as const;
export type LinkTargetType = (typeof LINK_TARGET_TYPES)[number];

export interface LinkTarget {
  type: LinkTargetType;
  id: string;
}

export const LINK_HOURS = 24;

const hashToken = (token: string): string => crypto.createHash("sha256").update(token).digest("hex");

/** 32 random bytes in base64url: 43 characters. Anything else is not worth a query. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Creates a link and replaces the contact's unused link for the same item. Call inside a transaction. */
export async function createMagicLink(
  tx: Queryable,
  input: {
    teamId: string;
    clientId: string;
    contactId: string;
    target: LinkTarget | null;
    createdBy: { userId: string | null; name: string };
  }
): Promise<{ url: string; expiresAt: string }> {
  const { target } = input;
  // Two people sharing at the same moment must not leave two working links. NO KEY: a sign-in with the old
  // link holds that link while its new session refers to the contact, so a full lock could deadlock with it.
  await tx.query(`SELECT id FROM client_contacts WHERE id = $1 FOR NO KEY UPDATE`, [input.contactId]);
  await tx.query(
    `UPDATE client_portal_magic_links SET revoked_at = NOW()
      WHERE contact_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL
        AND target_type IS NOT DISTINCT FROM $2 AND target_id IS NOT DISTINCT FROM $3::uuid`,
    [input.contactId, target?.type ?? null, target?.id ?? null]
  );

  const token = crypto.randomBytes(32).toString("base64url");
  const created = await tx.query(
    `INSERT INTO client_portal_magic_links
       (team_id, client_id, contact_id, target_type, target_id, token_hash, created_by_user_id, created_by_name, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW() + INTERVAL '${LINK_HOURS} hours')
     RETURNING expires_at`,
    [
      input.teamId,
      input.clientId,
      input.contactId,
      target?.type ?? null,
      target?.id ?? null,
      hashToken(token),
      input.createdBy.userId,
      input.createdBy.name,
    ]
  );
  return {
    url: `${getClientPortalBaseUrl()}/go#${token}`,
    expiresAt: new Date(created.rows[0].expires_at).toISOString(),
  };
}

interface UsableLink {
  id: string;
  teamId: string;
  clientId: string;
  contactId: string;
  contactName: string;
  clientName: string;
  workspaceName: string;
  createdByName: string;
  target: LinkTarget | null;
  targetProjectId: string | null;
  /** The login to sign in, or null when this person has never signed in. */
  login: { id: string; name: string; role: string; email: string } | null;
}

/**
 * A link that still works, with the person's access read live. Null for an unknown, used, expired or
 * replaced link, and when the person, their login, the client or its portal access is no longer active.
 */
async function findUsableLink(q: Queryable, token: string, lock: boolean): Promise<UsableLink | null> {
  if (!TOKEN_SHAPE.test(token)) return null;
  const result = await q.query(
    `SELECT l.id, l.team_id, l.client_id, l.contact_id, l.target_type, l.target_id, l.created_by_name,
            cc.name AS contact_name, cc.activated_at,
            COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) AS client_name,
            COALESCE(
              (SELECT NULLIF(BTRIM(cps.portal_title), '') FROM client_portal_settings cps
                WHERE cps.organization_team_id = l.team_id LIMIT 1),
              t.name) AS workspace_name,
            (SELECT th.project_id FROM client_portal_threads th
              WHERE l.target_type = 'thread' AND th.id = l.target_id) AS thread_project_id,
            cu.id AS login_id, cu.name AS login_name, cu.role AS login_role, cu.email AS login_email,
            cu.status AS login_status
       FROM client_portal_magic_links l
       JOIN client_contacts cc ON cc.id = l.contact_id AND cc.client_id = l.client_id AND cc.team_id = l.team_id
       JOIN clients c ON c.id = l.client_id
       JOIN teams t ON t.id = l.team_id
       LEFT JOIN client_users cu ON cu.id = cc.client_user_id
      WHERE l.token_hash = $1
        AND l.consumed_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > NOW()
        AND cc.disabled_at IS NULL
        AND c.deleted_at IS NULL AND c.status <> 'inactive'
        AND ${CLIENT_PORTAL_ACCESS_ACTIVE_SQL}
        AND (cu.id IS NULL OR (cu.status IN ('active', 'pending') AND cu.deleted_at IS NULL))
        AND (l.target_type IS DISTINCT FROM 'invoice' OR ${contactSeesBillingSql("cc")})
      ${lock ? "FOR UPDATE OF l" : ""}`,
    [hashToken(token)]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    teamId: row.team_id,
    clientId: row.client_id,
    contactId: row.contact_id,
    contactName: row.contact_name,
    clientName: row.client_name,
    workspaceName: row.workspace_name,
    createdByName: row.created_by_name,
    target: row.target_type ? { type: row.target_type, id: row.target_id } : null,
    targetProjectId: row.thread_project_id ?? (row.target_type === "project" ? row.target_id : null),
    login:
      row.activated_at && row.login_id && row.login_status === "active"
        ? { id: row.login_id, name: row.login_name, role: row.login_role, email: row.login_email }
        : null,
  };
}

const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? "";

export interface LinkTargetDto {
  targetType: LinkTargetType | null;
  targetId: string | null;
  targetProjectId: string | null;
}

const targetDto = (link: UsableLink): LinkTargetDto => ({
  targetType: link.target?.type ?? null,
  targetId: link.target?.id ?? null,
  targetProjectId: link.targetProjectId,
});

export type LinkInspection =
  | { status: "expired" }
  | ({
      status: "ready" | "sign_in_required";
      firstName: string;
      workspaceName: string;
      /** The portal the item belongs to, so signing in with a code opens it there. */
      organizationId: string;
    } & LinkTargetDto);

/** What the "Continue as ..." page shows. Never uses the link up. */
export async function inspectMagicLink(token: string): Promise<LinkInspection> {
  const link = await findUsableLink(db, token, false);
  if (!link) return { status: "expired" };
  return {
    status: link.login ? "ready" : "sign_in_required",
    firstName: firstWord(link.contactName),
    workspaceName: link.workspaceName,
    organizationId: link.teamId,
    ...targetDto(link),
  };
}

/** Uses the link up and signs its contact in, for that one client only. */
export async function consumeMagicLink(input: {
  token: string;
  userAgent?: string | null;
}): Promise<ClientSession & LinkTargetDto> {
  const expired = () =>
    new PortalError(410, "This link has expired or was already used. Ask your project team for a new one.", "LINK_EXPIRED");

  return withTransaction(async tx => {
    // The row lock makes a double tap, or two devices, take turns: the second finds the link used.
    const link = await findUsableLink(tx, input.token, true);
    if (!link) throw expired();
    if (!link.login) {
      throw new PortalError(403, "Sign in with an email code first. The link keeps working after that.", "SIGN_IN_REQUIRED");
    }

    const organizations = await TokenService.loadClientUserOrganizations(link.login.id, tx);
    const current = organizations.find(org => org.teamId === link.teamId && org.clientId === link.clientId);
    if (!current) throw expired();

    await tx.query(`UPDATE client_portal_magic_links SET consumed_at = NOW() WHERE id = $1`, [link.id]);
    const session = await startSession(tx, {
      clientUserId: link.login.id,
      userAgent: input.userAgent,
      link: { id: link.id, teamId: link.teamId, clientId: link.clientId, contactId: link.contactId },
    });
    await recordAuditEvent(tx, {
      teamId: link.teamId,
      event: "Signed in with a shared link",
      actor: { side: "client", name: link.contactName, contactId: link.contactId },
      clientId: link.clientId,
      clientName: link.clientName,
      targetType: "client_user",
      targetId: link.contactId,
      targetLabel: `${link.contactName} · link shared by ${link.createdByName}`,
      metadata: { link_id: link.id, shared_by: link.createdByName, target_type: link.target?.type ?? null, target_id: link.target?.id ?? null },
    });
    const signedIn = await buildClientSession(
      { login: link.login, organizations: [current], current, session },
      tx
    );
    return { ...signedIn, ...targetDto(link) };
  });
}
