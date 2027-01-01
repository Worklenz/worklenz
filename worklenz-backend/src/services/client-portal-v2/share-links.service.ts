import db from "../../config/db";
import { CLIENT_VISIBLE_INVOICE_SQL } from "../../controllers/client-portal/client-portal-invoice-helpers";
import { clientCan } from "../../shared/client-portal-permissions";
import { withTransaction } from "../client-contacts-service";
import { AuditActor, recordAuditEvent } from "./audit.service";
import { listClientApprovals, listClientChangeRequests, listClientProjects } from "./client-read.service";
import { listClientThreads } from "./client-write.service";
import { PortalError, badRequest, conflict, notFound } from "./errors";
import { LINK_TARGET_TYPES, LinkTarget, LinkTargetType, createMagicLink } from "./magic-links.service";
import { loadContactSubject } from "./preview.service";
import { getClientSections } from "./client-sections";
import { holdOrganizationAccess } from "./organization-lock";
import { ClientSubject } from "./subject";
import { Queryable } from "./types";

/**
 * Sharing by hand: a team member copies a link, or opens WhatsApp with a message ready to send. Nothing
 * is sent from here. The audit event is also what marks an item as "nudged today".
 */

export const SHARE_CHANNELS = ["whatsapp", "copy"] as const;
export type ShareChannel = (typeof SHARE_CHANNELS)[number];

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_SHAPE.test(value);

/** The item to open, or null for the portal's home page. */
export function parseLinkTarget(type: unknown, id: unknown): LinkTarget | null {
  const absent = (value: unknown) => value === undefined || value === null || value === "";
  if (absent(type) && absent(id)) return null;
  if (!(LINK_TARGET_TYPES as readonly unknown[]).includes(type)) throw badRequest("Invalid target_type");
  if (!isUuid(id)) throw badRequest("Invalid target_id", "INVALID_ID");
  return { type: type as LinkTargetType, id: id.toLowerCase() };
}

export interface VisibleItem {
  label: string;
  /** This person is the one the item waits for. */
  isDecider: boolean;
}

/**
 * The item as this person would find it in the portal, or null when they cannot open it. It asks the
 * same read functions the client app uses, so a link is never made for a draft or a hidden project.
 */
async function findVisibleItem(q: Queryable, subject: ClientSubject, target: LinkTarget): Promise<VisibleItem | null> {
  switch (target.type) {
    case "approval": {
      const item = (await listClientApprovals(q, subject)).find(approval => approval.id === target.id);
      return item ? { label: item.title, isDecider: item.can_decide } : null;
    }
    case "change_request": {
      const item = (await listClientChangeRequests(q, subject)).find(request => request.id === target.id);
      return item ? { label: item.title, isDecider: item.needs_your_reply } : null;
    }
    case "project": {
      const item = (await listClientProjects(q, subject)).find(project => project.id === target.id);
      return item ? { label: item.name, isDecider: false } : null;
    }
    case "thread": {
      const item = (await listClientThreads(subject)).find(thread => thread.id === target.id);
      return item ? { label: item.context.label, isDecider: false } : null;
    }
    case "invoice": {
      if (!clientCan(subject, "view_billing")) return null;
      if (!(await getClientSections(q, subject.teamId, subject.clientId)).invoices) return null;
      const result = await q.query(
        `SELECT i.invoice_no FROM client_portal_invoices i
          WHERE i.id = $1 AND i.client_id = $2 AND i.organization_team_id = $3 AND ${CLIENT_VISIBLE_INVOICE_SQL}`,
        [target.id, subject.clientId, subject.teamId]
      );
      return result.rows[0] ? { label: result.rows[0].invoice_no, isDecider: false } : null;
    }
  }
}

interface ContactDetails {
  name: string;
  phone: string | null;
  language: string;
  clientId: string;
  clientName: string;
  portalActive: boolean;
  signInRequired: boolean;
}

async function loadContactDetails(q: Queryable, teamId: string, contactId: string): Promise<ContactDetails> {
  const result = await q.query(
    `SELECT cc.name, cc.phone, COALESCE(cc.language, 'en') AS language, cc.client_id,
            COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) AS client_name,
            (cc.client_user_id IS NULL OR cc.activated_at IS NULL) AS sign_in_required,
            COALESCE((SELECT cpa.is_active FROM client_portal_access cpa WHERE cpa.client_id = c.id LIMIT 1), TRUE) AS portal_active
       FROM client_contacts cc
       JOIN clients c ON c.id = cc.client_id AND c.deleted_at IS NULL
      WHERE cc.id = $1 AND cc.team_id = $2`,
    [contactId, teamId]
  );
  const row = result.rows[0];
  if (!row) throw notFound("Client user");
  return {
    name: row.name,
    phone: row.phone ?? null,
    language: row.language,
    clientId: row.client_id,
    clientName: row.client_name,
    portalActive: row.portal_active === true,
    signInRequired: row.sign_in_required === true,
  };
}

export interface ShareLinkResult {
  url: string | null;
  expires_at: string | null;
  sign_in_required: boolean;
  contact_name: string;
  contact_phone: string | null;
  contact_language: string;
}

/** POST /share-links: makes the link (unless only the message is wanted) and records who shared what. */
export async function shareLink(input: {
  teamId: string;
  actor: AuditActor;
  body: Record<string, unknown>;
}): Promise<ShareLinkResult> {
  const { teamId, actor, body } = input;
  if (!isUuid(body.contact_id)) throw badRequest("Invalid contact_id", "INVALID_ID");
  const contactId = body.contact_id;
  if (!(SHARE_CHANNELS as readonly unknown[]).includes(body.channel)) throw badRequest("Invalid channel");
  const channel = body.channel as ShareChannel;
  if (body.include_link !== undefined && typeof body.include_link !== "boolean") {
    throw badRequest("include_link must be true or false");
  }
  const includeLink = body.include_link !== false;
  if (!includeLink && channel === "copy") throw badRequest("Copying needs a link");
  const target = parseLinkTarget(body.target_type, body.target_id);

  const contact = await loadContactDetails(db, teamId, contactId);
  const unavailable = () =>
    conflict(`${contact.name} can't use the portal right now. Reactivate their access first.`, "CONTACT_UNAVAILABLE");
  if (!contact.portalActive) throw unavailable();
  // Finds active and invited people only, so a deactivated person or client lands in the catch.
  const loadSubject = (q: Queryable) =>
    loadContactSubject(q, teamId, contactId).catch(error => {
      throw error instanceof PortalError && error.status === 404 ? unavailable() : error;
    });
  const subject = await loadSubject(db);

  const item = target ? await findVisibleItem(db, subject, target) : null;
  if (target && !item) {
    throw conflict(`${contact.name} can't open this item in the portal.`, "ITEM_NOT_VISIBLE");
  }

  const link = await withTransaction(async tx => {
    if (includeLink) await holdOrganizationAccess(tx, teamId, contact.clientId);
    const created = includeLink
      ? await createMagicLink(tx, {
          teamId,
          clientId: contact.clientId,
          contactId,
          target,
          createdBy: { userId: actor.userId ?? null, name: actor.name },
        })
      : null;
    // Again, now that the client and the contact are locked: a deactivation that finished since the first
    // check has already revoked the links it found, and would miss this one.
    if (created) await loadSubject(tx);
    await recordAuditEvent(tx, {
      teamId,
      event: created ? "Portal link shared" : "WhatsApp message prepared",
      actor,
      clientId: contact.clientId,
      clientName: contact.clientName,
      targetType: "client_user",
      targetId: contactId,
      targetLabel: [contact.name, item?.label, channel === "whatsapp" ? "WhatsApp" : "Copied link"]
        .filter(Boolean)
        .join(" · "),
      metadata: { channel, target_type: target?.type ?? null, target_id: target?.id ?? null, contact_name: contact.name },
    });
    return created;
  });

  return {
    url: link?.url ?? null,
    expires_at: link?.expiresAt ?? null,
    sign_in_required: contact.signInRequired,
    contact_name: contact.name,
    contact_phone: contact.phone,
    contact_language: contact.language,
  };
}

export interface ShareRecipient {
  contact_id: string;
  name: string;
  email: string;
  phone: string | null;
  language: string;
  sign_in_required: boolean;
}

export interface ShareRecipients {
  recipients: ShareRecipient[];
  client_name: string;
  item_label: string | null;
  workspace_name: string;
  sender_name: string;
}

/** GET /share-links/recipients: who can open the item, whoever it waits for first. */
export async function listShareRecipients(input: {
  teamId: string;
  senderName: string;
  query: Record<string, unknown>;
}): Promise<ShareRecipients> {
  const { teamId, query } = input;
  if (!isUuid(query.client_id)) throw badRequest("Invalid client_id", "INVALID_ID");
  const target = parseLinkTarget(query.target_type, query.target_id);

  const org = await db.query(
    `SELECT COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) AS client_name,
            COALESCE(
              (SELECT NULLIF(BTRIM(cps.portal_title), '') FROM client_portal_settings cps
                WHERE cps.organization_team_id = c.team_id LIMIT 1),
              t.name) AS workspace_name
       FROM clients c JOIN teams t ON t.id = c.team_id
      WHERE c.id = $1 AND c.team_id = $2 AND c.deleted_at IS NULL`,
    [query.client_id, teamId]
  );
  if (!org.rows[0]) throw notFound("Client");

  const contacts = await db.query(
    `SELECT cc.id
       FROM client_contacts cc
       JOIN clients c ON c.id = cc.client_id AND c.status <> 'inactive'
       LEFT JOIN client_users cu ON cu.id = cc.client_user_id
      WHERE cc.client_id = $1 AND cc.team_id = $2 AND cc.disabled_at IS NULL
        AND (cu.id IS NULL OR (cu.status IN ('active', 'pending') AND cu.deleted_at IS NULL))
        AND COALESCE((SELECT cpa.is_active FROM client_portal_access cpa WHERE cpa.client_id = c.id LIMIT 1), TRUE)
      ORDER BY LOWER(cc.name), cc.id`,
    [query.client_id, teamId]
  );

  const found: Array<{ recipient: ShareRecipient; isDecider: boolean; label: string | null }> = [];
  // One person at a time: a client has a handful of people, and this must not take the whole pool.
  for (const { id } of contacts.rows) {
    const subject = await loadContactSubject(db, teamId, id).catch(error => {
      if (error instanceof PortalError && error.status === 404) return null;
      throw error;
    });
    if (!subject) continue;
    const item = target ? await findVisibleItem(db, subject, target) : null;
    if (target && !item) continue;
    const details = await loadContactDetails(db, teamId, id);
    found.push({
      recipient: {
        contact_id: id,
        name: details.name,
        email: subject.email,
        phone: details.phone,
        language: details.language,
        sign_in_required: details.signInRequired,
      },
      isDecider: item?.isDecider ?? false,
      label: item?.label ?? null,
    });
  }

  return {
    recipients: [...found.filter(entry => entry.isDecider), ...found.filter(entry => !entry.isDecider)].map(
      entry => entry.recipient
    ),
    client_name: org.rows[0].client_name,
    item_label: found[0]?.label ?? null,
    workspace_name: org.rows[0].workspace_name,
    sender_name: input.senderName,
  };
}

export interface LastNudge {
  at: string;
  by_name: string;
  channel: ShareChannel;
  contact_name: string;
}

/** The latest share or nudge per item, from the audit log. Older than two days no longer matters. */
export async function getLastNudges(q: Queryable, teamId: string, itemIds: string[]): Promise<Map<string, LastNudge>> {
  if (itemIds.length === 0) return new Map();
  const result = await q.query(
    `SELECT DISTINCT ON (ev.metadata ->> 'target_id')
            ev.metadata ->> 'target_id' AS item_id, ev.created_at, ev.actor_name,
            ev.metadata ->> 'channel' AS channel, ev.metadata ->> 'contact_name' AS contact_name
       FROM client_portal_audit_events ev
      WHERE ev.team_id = $1 AND ev.event_type = 'access'
        AND ev.event_key IN ('Portal link shared', 'WhatsApp message prepared')
        AND ev.created_at > NOW() - INTERVAL '2 days'
        AND ev.metadata ->> 'target_id' = ANY($2::text[])
      ORDER BY ev.metadata ->> 'target_id', ev.created_at DESC`,
    [teamId, itemIds]
  );
  return new Map(
    result.rows.map(row => [
      row.item_id as string,
      {
        at: new Date(row.created_at).toISOString(),
        by_name: row.actor_name,
        channel: row.channel as ShareChannel,
        contact_name: row.contact_name ?? "",
      },
    ])
  );
}
