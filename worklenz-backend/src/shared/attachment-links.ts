import { signPortalFile } from "./private-portal-files";

/**
 * Signed links to task, comment and project update attachments. Make them only after checking that the person
 * may see the task or project. They last long enough for a page that stays open during a working day.
 */
const LINK_SECONDS = 12 * 3600;

/** A list that is loaded again gets the same link for a while, so the browser can reuse the pictures it has. */
const REUSE_MS = 2 * 3600 * 1000;
const MAX_REUSED_LINKS = 10_000;
const recentLinks = new Map<string, { link: string; reuseUntil: number }>();

export async function signAttachment(key: string, name: string): Promise<string | null> {
  const id = JSON.stringify([key, name]);
  const recent = recentLinks.get(id);
  if (recent && recent.reuseUntil > Date.now()) return recent.link;

  const link = await signPortalFile(key, name, LINK_SECONDS);
  recentLinks.delete(id);
  if (!link) return null;
  // A Map keeps insertion order, so the first entry is the oldest.
  if (recentLinks.size >= MAX_REUSED_LINKS) recentLinks.delete(recentLinks.keys().next().value as string);
  recentLinks.set(id, { link, reuseUntil: Date.now() + REUSE_MS });
  return link;
}

/** Replaces each attachment's storage `key` with a signed `url`. */
export async function addAttachmentLinks(attachments: Array<Record<string, any>> | null | undefined): Promise<void> {
  await Promise.all(
    (attachments ?? []).map(async attachment => {
      const { key } = attachment;
      delete attachment.key;
      attachment.url = key ? await signAttachment(key, attachment.name || "attachment") : null;
    })
  );
}

/**
 * Whether a project update attachment's key is one `getProjectCommentAttachmentKey` makes for this project. The
 * browser sends the key back when it posts the message, so any other key could name someone else's file. The
 * ids may be in capitals in the key: it keeps what the upload sent.
 */
export const isProjectCommentAttachmentKey = (key: unknown, teamId: string, projectId: string): boolean => {
  if (typeof key !== "string") return false;
  const [root, team, project, folder, file, ...rest] = key.split("/");
  const same = (part: string | undefined, id: string) => part?.toLowerCase() === id?.toLowerCase();
  return Boolean(root) && same(team, teamId) && same(project, projectId) && folder === "comments" && Boolean(file) &&
    file !== ".." && file !== "." && rest.length === 0;
};
