import path from "path";
import type { NextFunction, Request, Response } from "express";
import { isSafeInlineFile } from "./local-file-headers";
import { createPresignedUrlWithClient, getPublicUrl } from "./storage";
import { log_error } from "./utils";
import type { ClientPortalStoragePurpose } from "./storage";

/**
 * Files in the Client Portal that only certain people may open. The database keeps their plain address, which
 * must never be enough to open one: people get a signed link that expires, made after their access was checked.
 * Avatars, service images and logos are public and are not listed here.
 */
const PRIVATE_PURPOSES: ClientPortalStoragePurpose[] = [
  "request-attachments",
  "ticket-attachments",
  "chat-files",
  "documents",
  "payment-proofs",
  "general",
];

/** {env}/organizations/{team}/client-portal/{purpose}/{owner}/{file}, see `getClientPortalStorageKey`. */
const PRIVATE_KEY = new RegExp(
  `^[^/]+/organizations/([^/]+)/client-portal/(?:${PRIVATE_PURPOSES.join("|")})/([^/]+)(?:/|$)`,
  "i"
);

/** Project files, exports and attachments. The app only ever opens these through signed links. */
const SIGNED_ONLY_KEYS = [
  /^[^/]+\/[^/]+\/projects\/[^/]+\/(?:files|task-exports)(?:\/|$)/i,
  /^[^/]+\/organizations\/[^/]+\/audit-log-exports(?:\/|$)/i,
  // {root}/{team}/{project}/...: attachments of tasks, task comments and project updates.
  /^[^/]+\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\//i,
];

/** How long a link works. Short for clients, so a copied link stops working soon after access is removed. */
export const PORTAL_LINK_SECONDS = { client: 60, staff: 3600 } as const;

/** Whether a stored file is private. A payment proof must be: its plain address must not open it. */
export const isPrivatePortalKey = (key: string): boolean => PRIVATE_KEY.test(key);

const needsSignedLink = (key: string): boolean =>
  [PRIVATE_KEY, ...SIGNED_ONLY_KEYS].some(pattern => pattern.test(key));

/**
 * A signed link to a stored file. Shows it when that is safe, otherwise downloads it. Null when no link can be
 * made: callers often answer after saving something, and that must not look like the save failed.
 */
export async function signPortalFile(
  key: string,
  name: string,
  expiresInSeconds: number
): Promise<string | null> {
  try {
    return (await createPresignedUrlWithClient(key, name, expiresInSeconds, isSafeInlineFile(key))) || null;
  } catch (error) {
    log_error(error);
    return null;
  }
}

const withoutScheme = (url: string) => url.replace(/^https?:/i, "");

/**
 * The storage key behind a plain address made by `getPublicUrl`, or null for any other text. http and https
 * count as the same, so files stored before a server moved to https still open.
 */
function keyFromPublicUrl(url: string): string | null {
  const base = withoutScheme(getPublicUrl(""));
  const address = withoutScheme(url);
  if (!address.startsWith(base)) return null;
  const key = address.slice(base.length).split(/[?#]/)[0];
  // A stored key is always in its simplest form. Anything else was typed by hand.
  return key && path.posix.normalize(key) === key && !key.startsWith("..") ? key : null;
}

/**
 * What to return for a stored file address. A private file becomes a signed link, but only when it belongs to
 * this team and to one of `owners` (the client, or the invoice for a proof staff uploaded): clients could once
 * type an address as their payment proof, and it must not open someone else's file. Everything else, such as a
 * typed payment reference, is returned as it is.
 */
export async function openablePortalUrl(
  url: string | null | undefined,
  input: { teamId: string; owners: Array<string | null | undefined>; expiresInSeconds: number }
): Promise<string | null> {
  if (!url) return null;
  const key = keyFromPublicUrl(url);
  const match = key ? PRIVATE_KEY.exec(key) : null;
  if (!key || !match) return url;

  const [, teamId, owner] = match;
  if (teamId !== input.teamId || !input.owners.includes(owner)) return null;
  return signPortalFile(key, path.posix.basename(key), input.expiresInSeconds);
}

/**
 * Refuses the plain address of a private file. Mount before the static handler of local storage.
 */
export function blockPrivateFiles(req: Request, res: Response, next: NextFunction) {
  let key: string;
  try {
    // Resolved the way the static handler does, so another spelling of the address can't get past.
    key = path.posix.normalize(decodeURIComponent(req.path).replace(/\\/g, "/")).replace(/^\/+/, "");
  } catch {
    return res.status(400).end();
  }
  if (needsSignedLink(key)) return res.status(404).end();
  return next();
}
