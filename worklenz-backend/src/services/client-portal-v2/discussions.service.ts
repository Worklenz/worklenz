import db from "../../config/db";
import { buildAssigneeScopeFilter, canUserViewTask, resolveAssigneeTaskScope, getUsersWhoCanViewTask } from "../../shared/assignee-task-scope";
import { htmlToPlainText, sanitizeDiscussionHtml } from "../../shared/utils";
import { withTransaction } from "../client-contacts-service";
import { AuditActor, recordAuditEvent } from "./audit.service";
import {
  DiscussionScope,
  OWNER_OR_ADMIN_ROLE_SQL,
  buildThreadAccessSql,
  canAccessProjectForDiscussions,
  canUseGeneralForClient,
} from "./discussion-access";
import { isAccountOwnerOf, listOwnClientIds } from "./staff-access";
import { badRequest, conflict, notFound } from "./errors";
import { notifyClientUsers, notifyMentionedMembers } from "./notify.service";
import { ProjectRef, assertOwnProject, getProjectRef, holdProjectClient } from "./project-core";
import { CONTACT_CAN_OPEN_PROJECT_SQL, projectOpenForPortalSql } from "./scope";
import { PortalSide, Queryable } from "./types";
import { USER_VIEW_SQL } from "./users.service";
import { containsPattern } from "./list-params";

/**
 * Discussions keep communication attached to what it is about: the client in general (`client`),
 * the project in general (`project`), a Client Visible task, a Client Visible file, an approval, or
 * a change request. A thread mixes client-visible replies and internal comments, strictly separated
 * per message:
 *   - an internal comment is never returned by any client-facing API and never notifies a client
 *   - a client-user mention exists only on a client-visible message
 *   - a team-member mention exists only on an internal comment
 *   - starting a thread always sends a client-visible first message
 *
 * "Hidden from the client" is derived, not stored: it is true when the linked task or file is
 * Internal Only (or the approval is a Draft), so switching the item back to Client Visible restores
 * the thread for the client. General (`client`) threads are never hidden and never client_changed.
 */

export type ThreadContextType = "client" | "project" | "task" | "file" | "approval" | "change_request";
export type MessageVisibility = "client" | "internal";

export interface ThreadAttachmentView {
  id: string;
  /** The project file staff download from. Null once the file was removed from the project. */
  file_id: string | null;
  name: string;
  /** File extension without the dot, lower case. */
  type: string;
  size: number;
}

export const THREAD_MAX_ATTACHMENTS = 5;
export const THREAD_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

export interface ThreadReactionUserView {
  id: string;
  name: string;
  side: PortalSide;
}

export interface ThreadMessageReactionView {
  emoji: string;
  count: number;
  has_reacted: boolean;
  users: ThreadReactionUserView[];
}

export interface ThreadMessageView {
  id: string;
  author: string;
  side: PortalSide;
  visibility: MessageVisibility;
  text: string;
  at: string;
  mentions: string[];
  attachments: ThreadAttachmentView[];
  /** True for the signed-in staff member's own messages: only those can be edited or deleted. */
  mine: boolean;
  edited: boolean;
  /** A deleted message stays as a tombstone: no text, no attachments, so replies keep their quote. */
  deleted: boolean;
  reply_to: { id: string; author: string; snippet: string; deleted: boolean } | null;
  reactions: ThreadMessageReactionView[];
}

export interface ThreadView {
  id: string;
  /** Short reference staff can copy and search by, e.g. DS-000123. */
  ref_no: string;
  organization_id: string;
  organization_name: string;
  project_id: string | null;
  project_name: string | null;
  context: { type: ThreadContextType; ref_id: string | null; label: string };
  unread: boolean;
  hidden_from_client: boolean;
  /** The project has since moved to another client, or has none. The discussion is kept for staff. */
  client_changed: boolean;
  last_message: { text: string; visibility: MessageVisibility; at: string; attachment_count: number };
  messages: ThreadMessageView[];
}

// $1 = team id, $2 = staff user id (for per-user unread).
// `needs_reply` is shared by the team: the client wrote last and nobody marked it as done. An internal
// comment is not a reply.
//
// `ownOnlySql` is a condition that is true when the caller sees only their own clients. The project or the
// task can since have moved to another client, so its current name and title are left out for them.
export const threadSelect = (ownOnlySql: string): string => `
  SELECT th.id, th.ref_no, th.ref_seq, th.client_id, th.project_id, th.context_type, th.created_at,
         COALESCE(th.context_task_id, th.context_file_id, th.context_approval_id, th.context_change_request_id) AS context_ref,
         CASE WHEN NOT (${ownOnlySql}) OR p.client_id = th.client_id THEN p.name END AS project_name,
         COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) AS organization_name,
         CASE th.context_type
           WHEN 'client'   THEN 'General'
           WHEN 'project'  THEN 'General'
           WHEN 'task'     THEN COALESCE('Task: ' || COALESCE(NULLIF(cts.client_title, ''), t.name), 'Task')
           WHEN 'file'     THEN COALESCE('File: ' || pf.name, 'File')
           WHEN 'approval' THEN 'Approval: ' || ap.ref_no
           WHEN 'change_request' THEN 'Change request: ' || cr.cr_no
         END AS context_label,
         CASE
           WHEN th.context_type = 'client' THEN FALSE
           ELSE (p.client_id IS DISTINCT FROM th.client_id OR CASE th.context_type
             WHEN 'task'     THEN COALESCE(cts.visibility, 'internal') <> 'client'
             WHEN 'file'     THEN COALESCE(pf.portal_visibility, 'internal') <> 'client'
             WHEN 'approval' THEN ap.status = 'draft'
             ELSE FALSE
           END)
         END AS hidden_from_client,
         CASE
           WHEN th.context_type = 'client' THEN FALSE
           ELSE p.client_id IS DISTINCT FROM th.client_id
         END AS client_changed,
         EXISTS (
           SELECT 1 FROM client_portal_thread_messages m
            WHERE m.thread_id = th.id AND m.author_side = 'client' AND m.visibility <> 'client_only' AND m.deleted_at IS NULL
              AND m.created_at > COALESCE(
                    (SELECT r.last_read_at FROM client_portal_thread_reads r
                      WHERE r.thread_id = th.id AND r.user_id = $2), '-infinity'::timestamptz)
         ) AS unread,
         COALESCE((
           SELECT m.author_side = 'client' AND (th.inbox_done_at IS NULL OR m.created_at > th.inbox_done_at)
             FROM client_portal_thread_messages m
            WHERE m.thread_id = th.id AND m.visibility = 'client' AND m.deleted_at IS NULL
            ORDER BY m.created_at DESC, m.id DESC LIMIT 1
         ), FALSE) AS needs_reply,
         lm.body AS last_text, lm.visibility AS last_visibility, lm.created_at AS last_at,
         lm.attachment_count AS last_attachment_count
    FROM client_portal_threads th
    LEFT JOIN projects p ON p.id = th.project_id
    JOIN clients c ON c.id = th.client_id
    LEFT JOIN tasks t ON t.id = th.context_task_id
          AND (NOT (${ownOnlySql}) OR EXISTS (SELECT 1 FROM projects tp WHERE tp.id = t.project_id AND tp.client_id = th.client_id))
    LEFT JOIN client_portal_task_settings cts ON cts.task_id = t.id
    LEFT JOIN project_files pf ON pf.id = th.context_file_id
          AND (NOT (${ownOnlySql}) OR EXISTS (SELECT 1 FROM projects fp WHERE fp.id = pf.project_id AND fp.client_id = th.client_id))
    LEFT JOIN client_portal_approvals ap ON ap.id = th.context_approval_id
    LEFT JOIN client_portal_change_requests cr ON cr.id = th.context_change_request_id
    LEFT JOIN LATERAL (
      SELECT m.body, m.visibility, m.created_at,
             (SELECT COUNT(*)::int FROM client_portal_thread_message_attachments a WHERE a.message_id = m.id) AS attachment_count
        FROM client_portal_thread_messages m WHERE m.thread_id = th.id AND m.visibility <> 'client_only' AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 1
    ) lm ON TRUE
   WHERE th.organization_team_id = $1
`;

const threadSelectFor = (scope: DiscussionScope): string => threadSelect(scope.isAdmin ? "FALSE" : "TRUE");

function toView(row: any): ThreadView {
  return {
    id: row.id,
    ref_no: row.ref_no,
    organization_id: row.client_id,
    organization_name: row.organization_name,
    project_id: row.project_id ?? null,
    project_name: row.project_name ?? null,
    context: { type: row.context_type, ref_id: row.context_ref ?? null, label: row.context_label },
    unread: row.unread === true,
    hidden_from_client: row.context_type === "client" ? false : row.hidden_from_client === true,
    client_changed: row.context_type === "client" ? false : row.client_changed === true,
    last_message: { text: htmlToPlainText(row.last_text ?? ""), visibility: row.last_visibility ?? "client", at: row.last_at ?? row.created_at, attachment_count: row.last_attachment_count ?? 0 },
    messages: [],
  };
}

export interface ThreadsParams {
  project_id?: string;
  client_id?: string;
  unread?: boolean | string;
  context_type?: string;
  search?: string;
  page?: number;
  limit?: number;
}

const THREAD_CONTEXT_TYPES = ["client", "project", "task", "file", "approval", "change_request"];

/**
 * `unread` counts the threads with unread client messages for this staff user (the Discussions badge).
 * `needsReply` counts the threads the Inbox lists as waiting on the team, which leaves out deleted clients.
 */
export async function countThreadTotals(
  q: Queryable,
  scope: DiscussionScope,
  /** Only the threads of these clients; null for every client. */
  clientIds: string[] | null = null
): Promise<{ unread: number; needsReply: number }> {
  const values: unknown[] = [scope.teamId, scope.userId];
  const accessSql = [
    buildThreadAccessSql(scope, values),
    ...(clientIds ? [`th.client_id = ANY($${values.push(clientIds)}::uuid[])`] : []),
  ].join(" AND ");
  const result = await q.query(
    `SELECT COUNT(*) FILTER (WHERE u.unread)::int AS unread,
            COUNT(lc.id) FILTER (WHERE u.needs_reply)::int AS needs_reply
       FROM (${threadSelectFor(scope)} AND ${accessSql}) u
       LEFT JOIN clients lc ON lc.id = u.client_id AND lc.team_id = $1 AND lc.deleted_at IS NULL
      WHERE u.unread OR u.needs_reply`,
    values
  );
  return { unread: result.rows[0]?.unread ?? 0, needsReply: result.rows[0]?.needs_reply ?? 0 };
}

/** Every thread with unread client messages visible to `scope` (the Discussions badge). */
export async function countUnreadThreads(q: Queryable, scope: DiscussionScope): Promise<number> {
  return (await countThreadTotals(q, scope)).unread;
}

/** Threads of one client organization that have unread client messages visible to `scope`. */
export async function listUnreadThreadsForClient(
  q: Queryable,
  scope: DiscussionScope,
  clientId: string,
  /** The caller sees only their own clients, so a project that moved away is not named. */
  ownClientsOnly = !scope.isAdmin
): Promise<ThreadView[]> {
  const values: unknown[] = [scope.teamId, scope.userId, clientId];
  const accessSql = buildThreadAccessSql(scope, values);
  const result = await q.query(
    `SELECT u.* FROM (${threadSelect(ownClientsOnly ? "TRUE" : "FALSE")} AND ${accessSql}) u WHERE u.unread AND u.client_id = $3 ORDER BY u.last_at DESC NULLS LAST`,
    values
  );
  return result.rows.map(toView);
}

export async function listThreads(scope: DiscussionScope, params: ThreadsParams) {
  const page = Math.max(Number(params.page) || 1, 1);
  const limit = Math.min(Math.max(Number(params.limit) || 30, 1), 100);
  const filters: string[] = [];
  const values: unknown[] = [scope.teamId, scope.userId];

  const accessSql = buildThreadAccessSql(scope, values);
  filters.push(accessSql);

  if (params.project_id) filters.push(`th.project_id = $${values.push(params.project_id)}`);
  if (params.client_id) filters.push(`th.client_id = $${values.push(params.client_id)}`);
  if (params.context_type && THREAD_CONTEXT_TYPES.includes(params.context_type)) {
    filters.push(`th.context_type = $${values.push(params.context_type)}`);
  }
  const search = (params.search ?? "").trim();
  if (search) {
    const n = values.push(containsPattern(search));
    // A reference can be typed as DS-000123, DS-123 or just 123.
    const refNumber = /^(?:ds-?)?(\d{1,15})$/i.exec(search)?.[1];
    const refMatch = refNumber ? `th.ref_seq = $${values.push(refNumber)}::bigint OR ` : "";
    filters.push(`(${refMatch}th.ref_no ILIKE $${n} OR (p.name ILIKE $${n}${scope.isAdmin ? "" : " AND p.client_id = th.client_id"})
      OR COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) ILIKE $${n}
      OR EXISTS (SELECT 1 FROM client_portal_thread_messages sm WHERE sm.thread_id = th.id AND sm.visibility <> 'client_only' AND sm.deleted_at IS NULL AND regexp_replace(sm.body, '<[^>]+>', ' ', 'g') ILIKE $${n})
      OR COALESCE(NULLIF(cts.client_title, ''), t.name, pf.name, ap.ref_no, cr.cr_no,
                  CASE WHEN th.context_type IN ('client', 'project') THEN 'General' END) ILIKE $${n})`);
  }
  const onlyUnread = params.unread === true || params.unread === "true";

  const where = filters.length ? `AND ${filters.join(" AND ")}` : "";
  const limitParam = values.push(limit);
  const offsetParam = values.push((page - 1) * limit);

  const rows = await db.query(
    `SELECT l.*, COUNT(*) OVER()::int AS total_count
       FROM (${threadSelectFor(scope)} ${where}) l
      ${onlyUnread ? "WHERE l.unread" : ""}
      ORDER BY l.last_at DESC NULLS LAST, l.id
      LIMIT $${limitParam} OFFSET $${offsetParam}`,
    values
  );

  return {
    items: rows.rows.map(toView),
    total: rows.rows[0]?.total_count ?? 0,
    page,
    limit,
  };
}

/** One thread with every message, both client-visible and internal, as staff see it. Out of scope is 404. */
export async function getThread(q: Queryable, scope: DiscussionScope, threadId: string): Promise<ThreadView> {
  const values: unknown[] = [scope.teamId, scope.userId, threadId];
  const accessSql = buildThreadAccessSql(scope, values);
  const result = await q.query(`${threadSelectFor(scope)} AND th.id = $3 AND ${accessSql}`, values);
  if (result.rows.length === 0) throw notFound("Discussion");
  const view = toView(result.rows[0]);

  const messages = await q.query(
    `SELECT m.id, m.author_name, m.author_side, m.visibility, m.body, m.created_at, m.mentioned_contact_ids,
            m.author_user_id IS NOT DISTINCT FROM $2::uuid AS mine,
            m.edited_at IS NOT NULL AS edited, m.deleted_at IS NOT NULL AS deleted,
            pm.id AS parent_id, pm.author_name AS parent_author, pm.body AS parent_body,
            pm.deleted_at IS NOT NULL AS parent_deleted,
            COALESCE((SELECT array_agg(cc.name ORDER BY cc.name)
                        FROM client_contacts cc WHERE cc.id = ANY(m.mentioned_contact_ids)), '{}')
            || COALESCE((SELECT array_agg(u.name ORDER BY u.name)
                           FROM users u WHERE u.id = ANY(m.mentioned_user_ids)), '{}') AS mention_names,
            COALESCE((SELECT json_agg(json_build_object('id', a.id, 'file_id', pf.id, 'name', a.file_name,
                                                        'type', a.file_type, 'size', a.size::float)
                                      ORDER BY a.created_at, a.id)
                        FROM client_portal_thread_message_attachments a
                        LEFT JOIN project_files pf ON pf.id = a.file_id AND pf.status = 'active'
                       WHERE a.message_id = m.id), '[]'::json) AS attachments,
            COALESCE((
              SELECT json_agg(json_build_object(
                       'emoji', r_grp.emoji,
                       'count', r_grp.cnt,
                       'has_reacted', r_grp.has_reacted,
                       'users', r_grp.users
                     ) ORDER BY r_grp.cnt DESC, r_grp.first_at)
                FROM (
                  SELECT r.emoji,
                         COUNT(*)::int AS cnt,
                         BOOL_OR(r.user_id IS NOT DISTINCT FROM $2::uuid) AS has_reacted,
                         MIN(r.created_at) AS first_at,
                         json_agg(json_build_object(
                           'id', COALESCE(r.user_id, r.contact_id),
                           'name', r.reactor_name,
                           'side', r.reactor_side
                         ) ORDER BY r.created_at) AS users
                    FROM client_portal_thread_message_reactions r
                   WHERE r.message_id = m.id
                   GROUP BY r.emoji
                ) r_grp
            ), '[]'::json) AS reactions
       FROM client_portal_thread_messages m
       LEFT JOIN client_portal_thread_messages pm
              ON pm.id = m.parent_message_id AND pm.thread_id = m.thread_id AND pm.visibility <> 'client_only'
      WHERE m.thread_id = $1 AND m.visibility <> 'client_only'
      ORDER BY m.created_at, m.id`,
    [threadId, scope.userId]
  );
  view.messages = messages.rows.map(row => ({
    id: row.id,
    author: row.author_name,
    side: row.author_side,
    visibility: row.visibility,
    text: row.deleted ? "" : row.body,
    at: row.created_at,
    mentions: row.deleted ? [] : row.mention_names ?? [],
    attachments: row.deleted ? [] : row.attachments ?? [],
    mine: row.mine === true,
    edited: row.edited === true && row.deleted !== true,
    deleted: row.deleted === true,
    reply_to: row.parent_id
      ? {
          id: row.parent_id,
          author: row.parent_author,
          snippet: row.parent_deleted ? "" : truncate(htmlToPlainText(row.parent_body), 140),
          deleted: row.parent_deleted === true,
        }
      : null,
    reactions: row.deleted ? [] : (row.reactions ?? []),
  }));
  return view;
}

/**
 * Loads a thread for a staff user and marks it read for them, up to the newest message that was loaded.
 * A failed load leaves it unread, and so does a client message that arrives after the messages were read.
 * This relies on messages of a thread being timestamped in commit order (see `lockThreadForPosting`).
 */
export async function openThread(q: Queryable, scope: DiscussionScope, threadId: string): Promise<ThreadView> {
  const thread = await getThread(q, scope, threadId);
  // The newest time is looked up by id: a JavaScript date would drop the microseconds.
  const saved = await q.query(
    `WITH saved AS (
       INSERT INTO client_portal_thread_reads AS r (thread_id, user_id, last_read_at)
       SELECT $1::uuid, $2::uuid, MAX(m.created_at)
         FROM client_portal_thread_messages m
        WHERE m.thread_id = $1::uuid AND m.id = ANY($3::uuid[])
       HAVING COUNT(*) > 0
       ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at = GREATEST(r.last_read_at, EXCLUDED.last_read_at)
       RETURNING last_read_at
     )
     SELECT EXISTS (
       SELECT 1 FROM client_portal_thread_messages m
        WHERE m.thread_id = $1::uuid AND m.author_side = 'client' AND m.visibility <> 'client_only' AND m.deleted_at IS NULL
          AND m.created_at > COALESCE((SELECT last_read_at FROM saved), '-infinity'::timestamptz)
     ) AS unread`,
    [threadId, scope.userId, thread.messages.map(message => message.id)]
  );
  return { ...thread, unread: saved.rows[0]?.unread === true };
}

/**
 * Takes a conversation out of the team's Inbox without a reply. Only messages up to `messageId`, the
 * newest one the person was shown, are covered: a client message that arrived since keeps it there.
 */
export async function markThreadDone(
  q: Queryable,
  input: { scope: DiscussionScope; threadId: string; messageId: string }
): Promise<void> {
  const values: unknown[] = [input.threadId, input.scope.teamId, input.messageId, input.scope.userId];
  const accessSql = buildThreadAccessSql(input.scope, values, { thread: "th2", project: "p", client: "c" });
  const result = await q.query(
    `UPDATE client_portal_threads th
        SET inbox_done_at = GREATEST(th.inbox_done_at, m.created_at), inbox_done_by = $4
       FROM client_portal_thread_messages m
      WHERE th.id = $1 AND th.organization_team_id = $2
        AND m.id = $3 AND m.thread_id = th.id AND m.author_side = 'client' AND m.visibility = 'client'
        AND EXISTS (
          SELECT 1
            FROM client_portal_threads th2
            LEFT JOIN projects p ON p.id = th2.project_id
            JOIN clients c ON c.id = th2.client_id
           WHERE th2.id = th.id AND ${accessSql}
        )
      RETURNING th.id`,
    values
  );
  if (result.rows.length === 0) throw notFound("Message");
}

/**
 * Bumps the thread's last activity and holds its row until commit. Call it before inserting a message
 * and give the message `created_at = clock_timestamp()`: posts to one thread then run one at a time, so
 * a message that becomes visible later always has a later time and read markers cannot skip it.
 */
export async function lockThreadForPosting(tx: Queryable, threadId: string): Promise<void> {
  await tx.query(`UPDATE client_portal_threads SET last_message_at = clock_timestamp() WHERE id = $1`, [threadId]);
}

export interface ContextOptions {
  tasks: Array<{ id: string; label: string }>;
  files: Array<{ id: string; label: string }>;
  approvals: Array<{ id: string; label: string }>;
}

/**
 * The project, for someone who may discuss it. `ownClientIds` is set when they are its client's account owner. The
 * project can move to another client at any moment, so reads of what it shares must check those ids again.
 */
async function openProjectForDiscussions(
  q: Queryable,
  scope: DiscussionScope,
  projectId: string
): Promise<{ project: ProjectRef; ownClientIds: string[] | null }> {
  // Ownership first, so someone let in as the account owner is never treated as an ordinary member after a move.
  const ownsProject = !scope.isAdmin && (await isAccountOwnerOf(q, scope, "project", projectId));
  const ownClientIds = ownsProject ? await listOwnClientIds(q, scope) : null;
  if (!(await canAccessProjectForDiscussions(q, scope, projectId))) throw notFound("Project");
  const project = await getProjectRef(q, scope.teamId, projectId);
  assertOwnProject(project, ownClientIds);
  return { project, ownClientIds };
}

/** What a client-visible discussion can be about: Client Visible tasks and files, and non-Draft approvals (Owners, Admins and the client's account owner). */
export async function getContextOptions(q: Queryable, scope: DiscussionScope, projectId: string): Promise<ContextOptions> {
  const { ownClientIds } = await openProjectForDiscussions(q, scope, projectId);
  const seesEverything = scope.isAdmin || ownClientIds !== null;

  const taskParams: unknown[] = [projectId, ownClientIds];
  let assigneeClause = "";
  if (!seesEverything) {
    const assigneeScope = await resolveAssigneeTaskScope(scope.userId, projectId);
    const fragment = buildAssigneeScopeFilter(assigneeScope, "t.id", taskParams.length + 1);
    if (fragment.clause) {
      assigneeClause = `AND ${fragment.clause}`;
      taskParams.push(...fragment.params);
    }
  }

  const [tasks, files, approvals] = await Promise.all([
    q.query(
      `SELECT t.id, (p.key || '-' || t.task_no::text) AS key, COALESCE(NULLIF(cts.client_title, ''), t.name) AS title
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         JOIN client_portal_task_settings cts ON cts.task_id = t.id AND cts.visibility = 'client'
        WHERE t.project_id = $1 AND t.archived IS FALSE
          AND ($2::uuid[] IS NULL OR p.client_id = ANY($2::uuid[])) ${assigneeClause}
        ORDER BY t.task_no`,
      taskParams
    ),
    q.query(
      `SELECT f.id, f.name
         FROM project_files f
         JOIN projects p ON p.id = f.project_id
        WHERE f.project_id = $1 AND f.team_id = $2 AND f.status = 'active' AND f.portal_visibility = 'client'
          AND ($3::uuid[] IS NULL OR p.client_id = ANY($3::uuid[]))
        ORDER BY f.name`,
      [projectId, scope.teamId, ownClientIds]
    ),
    seesEverything
      ? q.query(
          // An account owner does not see the approvals of the project's previous client.
          `SELECT a.id, a.ref_no, a.title
             FROM client_portal_approvals a
             JOIN projects p ON p.id = a.project_id
            WHERE a.project_id = $1 AND a.organization_team_id = $2 AND a.status <> 'draft'
              AND ($3::uuid[] IS NULL OR (a.client_id = p.client_id AND p.client_id = ANY($3::uuid[])))
            ORDER BY a.ref_no DESC`,
          [projectId, scope.teamId, ownClientIds]
        )
      : Promise.resolve({ rows: [] as any[] }),
  ]);
  return {
    tasks: tasks.rows.map(row => ({ id: row.id, label: `${row.key} · ${row.title}` })),
    files: files.rows.map(row => ({ id: row.id, label: row.name })),
    approvals: approvals.rows.map(row => ({ id: row.id, label: `${row.ref_no} · ${row.title}` })),
  };
}

/** Active client users on the project: the people a client-visible message can mention and notify. */
export async function getMentionOptions(
  q: Queryable,
  scope: DiscussionScope,
  projectId: string
): Promise<Array<{ id: string; name: string }>> {
  const { project } = await openProjectForDiscussions(q, scope, projectId);
  if (!project.clientId) return [];
  const result = await q.query(
    `SELECT u.id, u.name
       FROM (${USER_VIEW_SQL}) u
      WHERE u.client_id = $2 AND u.status_key = 'active'
        AND ${CONTACT_CAN_OPEN_PROJECT_SQL("u.id", "$3")}
      ORDER BY u.name`,
    [scope.teamId, project.clientId, projectId]
  );
  return result.rows.map(row => ({ id: row.id as string, name: row.name as string }));
}

/** The project's staff an internal comment can mention: in `threadId` when given, only those who can open it. */
export async function getMemberMentionOptions(
  q: Queryable,
  scope: DiscussionScope,
  projectId: string,
  threadId?: string
): Promise<Array<{ id: string; name: string }>> {
  if (!(await canAccessProjectForDiscussions(q, scope, projectId))) throw notFound("Project");
  await getProjectRef(q, scope.teamId, projectId);
  return activeProjectMembers(q, scope.teamId, projectId, { threadId });
}

/** Active portal users of a client organization (no project check), optionally narrowed to given contact ids. */
export async function activeClientContacts(
  q: Queryable,
  teamId: string,
  clientId: string,
  onlyIds?: string[]
): Promise<Array<{ id: string; name: string }>> {
  const result = await q.query(
    `SELECT u.id, u.name
       FROM (${USER_VIEW_SQL}) u
      WHERE u.client_id = $2 AND u.status_key = 'active'
        AND ($3::uuid[] IS NULL OR u.id = ANY($3::uuid[]))
      ORDER BY u.name`,
    [teamId, clientId, onlyIds ?? null]
  );
  return result.rows.map(row => ({ id: row.id as string, name: row.name as string }));
}

/** Staff who can open the client's General conversation: Owners, Admins, and the active non-guest account owner. */
export async function activeGeneralStaffMembers(
  q: Queryable,
  teamId: string,
  clientId: string,
  onlyIds?: string[]
): Promise<Array<{ id: string; name: string }>> {
  const result = await q.query(
    `SELECT DISTINCT u.id, u.name
       FROM team_members tm
       JOIN roles r ON r.id = tm.role_id
       JOIN users u ON u.id = tm.user_id
       JOIN clients c ON c.id = $2::uuid AND c.team_id = $1::uuid
      WHERE tm.team_id = $1::uuid
        AND tm.active IS TRUE
        AND u.is_deleted IS NOT TRUE
        AND (
          ${OWNER_OR_ADMIN_ROLE_SQL("r")}
          OR (c.account_owner_id = tm.id AND COALESCE(tm.is_guest, FALSE) IS FALSE)
        )
        AND ($3::uuid[] IS NULL OR u.id = ANY($3::uuid[]))
      ORDER BY u.name`,
    [teamId, clientId, onlyIds ?? null]
  );
  return result.rows.map(row => ({ id: row.id as string, name: row.name as string }));
}

/** Options for starting or replying in a client's General conversation. */
export async function getGeneralThreadOptions(
  q: Queryable,
  scope: DiscussionScope,
  clientId: string
): Promise<{ mentions: Array<{ id: string; name: string }>; members: Array<{ id: string; name: string }> }> {
  if (!(await canUseGeneralForClient(q, scope, clientId))) throw notFound("Client");
  const [mentions, members] = await Promise.all([
    activeClientContacts(q, scope.teamId, clientId),
    activeGeneralStaffMembers(q, scope.teamId, clientId),
  ]);
  return { mentions, members };
}

export interface DiscussionTargetClient {
  id: string;
  name: string;
  can_message_general: boolean;
  active_user_count: number;
  projects: Array<{ id: string; name: string }>;
}

/**
 * Clients and projects the caller may start a discussion with (max 50 clients, ordered by name).
 * A client appears only if the caller can message its General conversation or it has at least one
 * open portal-enabled project the caller may use.
 */
export async function getDiscussionTargets(
  q: Queryable,
  scope: DiscussionScope,
  filter: { search?: string; clientId?: string } = {}
): Promise<{ clients: DiscussionTargetClient[] }> {
  if (scope.isGuest || !scope.isActiveMember) return { clients: [] };

  const values: unknown[] = [scope.teamId];
  if (filter.clientId && !UUID_PATTERN.test(filter.clientId)) return { clients: [] };
  // Asked for one client, the answer must not depend on where it falls in the first 50.
  const clientClause = filter.clientId ? `AND c.id = $${values.push(filter.clientId)}::uuid` : "";
  const searchTerm = (filter.search ?? "").trim();
  const searchClause = searchTerm
    ? `AND (c.name ILIKE $${values.push(containsPattern(searchTerm))} OR c.company_name ILIKE $${values.length})`
    : "";

  let canGeneralSql: string;
  let projectMemberClause = "";
  if (scope.isAdmin) {
    canGeneralSql = "TRUE";
  } else if (scope.teamMemberId) {
    const tmParam = `$${values.push(scope.teamMemberId)}::uuid`;
    canGeneralSql = `(c.account_owner_id = ${tmParam})`;
    projectMemberClause = `AND (${canGeneralSql} OR EXISTS (
      SELECT 1
        FROM project_members pm
        LEFT JOIN project_access_levels pal ON pal.id = pm.project_access_level_id
       WHERE pm.project_id = p.id
         AND pm.team_member_id = ${tmParam}
         AND COALESCE(pal.key, '') <> 'GUEST'
    ))`;
  } else {
    return { clients: [] };
  }

  const result = await q.query(
    `SELECT c.id,
            COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) AS name,
            ${canGeneralSql} AS can_message_general,
            COALESCE((
              SELECT COUNT(*)::int
                FROM (${USER_VIEW_SQL}) u
               WHERE u.client_id = c.id AND u.status_key = 'active'
            ), 0) AS active_user_count,
            COALESCE((
              SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY LOWER(p.name), p.id)
                FROM projects p
                JOIN project_client_settings pcs ON pcs.project_id = p.id AND pcs.portal_enabled IS TRUE
               WHERE p.client_id = c.id
                 AND p.team_id = $1::uuid
                 AND ${projectOpenForPortalSql("p")}
                 ${projectMemberClause}
            ), '[]'::json) AS projects
       FROM clients c
      WHERE c.team_id = $1::uuid
        AND c.deleted_at IS NULL
        ${searchClause}
        ${clientClause}
        AND (
          ${canGeneralSql}
          OR EXISTS (
            SELECT 1
              FROM projects p
              JOIN project_client_settings pcs ON pcs.project_id = p.id AND pcs.portal_enabled IS TRUE
             WHERE p.client_id = c.id
               AND p.team_id = $1::uuid
               AND ${projectOpenForPortalSql("p")}
               ${projectMemberClause}
          )
        )
      ORDER BY LOWER(COALESCE(NULLIF(TRIM(c.company_name), ''), c.name)), c.id
      LIMIT 50`,
    values
  );

  return {
    clients: result.rows.map(row => ({
      id: row.id as string,
      name: row.name as string,
      can_message_general: row.can_message_general === true,
      active_user_count: Number(row.active_user_count) || 0,
      projects: Array.isArray(row.projects) ? row.projects : [],
    })),
  };
}

/**
 * Active project members who can use client discussions, so never guests. With `threadId`, only those who can open
 * that thread: a mention sends the start of the comment. Same rules as `buildThreadAccessSql`.
 */
async function activeProjectMembers(
  q: Queryable,
  teamId: string,
  projectId: string,
  options: { threadId?: string; onlyIds?: string[] } = {}
): Promise<Array<{ id: string; name: string }>> {
  const result = await q.query(
    `SELECT DISTINCT u.id, u.name, th.context_task_id,
            (${OWNER_OR_ADMIN_ROLE_SQL("r")}) AS is_admin
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id
       JOIN team_members tm ON tm.id = pm.team_member_id
       JOIN roles r ON r.id = tm.role_id
       JOIN users u ON u.id = tm.user_id
       LEFT JOIN project_access_levels pal ON pal.id = pm.project_access_level_id
       LEFT JOIN client_portal_threads th ON th.id = $4::uuid AND th.project_id = pm.project_id
      WHERE pm.project_id = $1 AND tm.team_id = $2
        AND tm.active IS TRUE AND u.is_deleted IS NOT TRUE
        AND ($3::uuid[] IS NULL OR u.id = ANY($3::uuid[]))
        AND ($4::uuid IS NULL OR th.id IS NOT NULL)
        AND (
          ${OWNER_OR_ADMIN_ROLE_SQL("r")}
          OR (
            COALESCE(tm.is_guest, FALSE) IS FALSE
            AND COALESCE(pal.key, '') <> 'GUEST'
            AND (th.id IS NULL
                 OR (th.context_type IN ('project', 'task', 'file') AND p.client_id IS NOT DISTINCT FROM th.client_id))
          )
        )
      ORDER BY u.name`,
    [projectId, teamId, options.onlyIds ?? null, options.threadId ?? null]
  );

  const taskId = result.rows[0]?.context_task_id as string | null | undefined;
  const members = result.rows.filter(row => row.is_admin !== true).map(row => row.id as string);
  const canViewTask = taskId && members.length > 0 ? await getUsersWhoCanViewTask(members, taskId, q) : null;
  return result.rows
    .filter(row => row.is_admin === true || !canViewTask || canViewTask.has(row.id as string))
    .map(row => ({ id: row.id as string, name: row.name as string }));
}

export interface ThreadContextRef {
  type: ThreadContextType;
  ref_id: string | null;
}

/**
 * Finds or creates the one thread for a context. A task or file must be Client Visible and an
 * approval must not be a Draft: an Internal Only item cannot host a client-visible discussion.
 */
export async function ensureThread(
  tx: Queryable,
  input: { teamId: string; projectId: string | null; clientId: string; context: ThreadContextRef; userId?: string | null; contactId?: string | null }
): Promise<string> {
  const { teamId, projectId, clientId, context } = input;

  if (context.type === "client") {
    const existing = await tx.query(
      `SELECT id FROM client_portal_threads
        WHERE organization_team_id = $1 AND client_id = $2 AND context_type = 'client'
        LIMIT 1`,
      [teamId, clientId]
    );
    if (existing.rows.length > 0) return existing.rows[0].id as string;

    const inserted = await tx.query(
      `INSERT INTO client_portal_threads
         (organization_team_id, client_id, project_id, context_type, created_by_user_id, created_by_contact_id)
       VALUES ($1, $2, NULL, 'client', $3, $4)
       ON CONFLICT (client_id) WHERE context_type = 'client' DO NOTHING
       RETURNING id`,
      [teamId, clientId, input.userId ?? null, input.contactId ?? null]
    );
    if (inserted.rows.length > 0) return inserted.rows[0].id as string;

    const reread = await tx.query(
      `SELECT id FROM client_portal_threads
        WHERE organization_team_id = $1 AND client_id = $2 AND context_type = 'client'
        LIMIT 1`,
      [teamId, clientId]
    );
    if (reread.rows.length === 0) throw conflict("Could not create General conversation", "CONFLICT");
    return reread.rows[0].id as string;
  }

  if (!projectId) throw badRequest("Choose a project", "MISSING_FIELDS");

  let taskId: string | null = null;
  let fileId: string | null = null;
  let approvalId: string | null = null;
  let changeRequestId: string | null = null;

  if (context.type === "task") {
    if (!context.ref_id) throw badRequest("Choose a task", "MISSING_FIELDS");
    const task = await tx.query(
      `SELECT t.id, COALESCE(cts.visibility, 'internal') AS visibility
         FROM tasks t LEFT JOIN client_portal_task_settings cts ON cts.task_id = t.id
        WHERE t.id = $1 AND t.project_id = $2`,
      [context.ref_id, projectId]
    );
    if (task.rows.length === 0) throw badRequest("That task is not in this project", "INVALID_CONTEXT");
    if (task.rows[0].visibility !== "client") {
      throw badRequest("An Internal Only task cannot host a client-visible discussion. Share it first.", "ITEM_NOT_SHARED");
    }
    taskId = context.ref_id;
  } else if (context.type === "file") {
    if (!context.ref_id) throw badRequest("Choose a file", "MISSING_FIELDS");
    const file = await tx.query(
      `SELECT portal_visibility FROM project_files WHERE id = $1 AND project_id = $2 AND team_id = $3 AND status = 'active'`,
      [context.ref_id, projectId, teamId]
    );
    if (file.rows.length === 0) throw badRequest("That file is not in this project", "INVALID_CONTEXT");
    if (file.rows[0].portal_visibility !== "client") {
      throw badRequest("An Internal Only file cannot host a client-visible discussion. Share it first.", "ITEM_NOT_SHARED");
    }
    fileId = context.ref_id;
  } else if (context.type === "approval") {
    if (!context.ref_id) throw badRequest("Choose an approval", "MISSING_FIELDS");
    const approval = await tx.query(
      `SELECT status FROM client_portal_approvals WHERE id = $1 AND project_id = $2 AND organization_team_id = $3 AND client_id = $4`,
      [context.ref_id, projectId, teamId, clientId]
    );
    if (approval.rows.length === 0) throw badRequest("That approval is not in this project", "INVALID_CONTEXT");
    if (approval.rows[0].status === "draft") {
      throw badRequest("A draft approval cannot host a client-visible discussion", "ITEM_NOT_SHARED");
    }
    approvalId = context.ref_id;
  } else if (context.type === "change_request") {
    if (!context.ref_id) throw badRequest("Choose a change request", "MISSING_FIELDS");
    const request = await tx.query(
      `SELECT 1 FROM client_portal_change_requests WHERE id = $1 AND project_id = $2 AND client_id = $3 AND organization_team_id = $4`,
      [context.ref_id, projectId, clientId, teamId]
    );
    if (request.rows.length === 0) throw badRequest("That change request is not in this project", "INVALID_CONTEXT");
    changeRequestId = context.ref_id;
  } else if (context.type !== "project") {
    throw badRequest("Invalid discussion context", "INVALID_CONTEXT");
  }

  const existing = await tx.query(
    `SELECT id, client_id FROM client_portal_threads
      WHERE project_id = $1 AND context_type = $2
        AND context_task_id IS NOT DISTINCT FROM $3
        AND context_file_id IS NOT DISTINCT FROM $4
        AND context_approval_id IS NOT DISTINCT FROM $5
        AND context_change_request_id IS NOT DISTINCT FROM $6
        AND client_id = $7 -- a previous client's discussion stays theirs
      LIMIT 1`,
    [projectId, context.type, taskId, fileId, approvalId, changeRequestId, clientId]
  );
  if (existing.rows.length > 0) {
    // The project moved to another client after this discussion started, so only the first client can read it.
    if (existing.rows[0].client_id !== clientId) {
      throw conflict("This discussion belongs to the project's previous client", "THREAD_OF_OTHER_CLIENT");
    }
    return existing.rows[0].id as string;
  }

  const created = await tx.query(
    `INSERT INTO client_portal_threads
       (organization_team_id, client_id, project_id, context_type, context_task_id, context_file_id, context_approval_id,
        context_change_request_id, created_by_user_id, created_by_contact_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [teamId, clientId, projectId, context.type, taskId, fileId, approvalId, changeRequestId, input.userId ?? null, input.contactId ?? null]
  );
  return created.rows[0].id as string;
}

/**
 * Records a change request message in the request's discussion thread (created on first use), so the
 * conversation shows in Discussions as well as in the change request. A change request message is always
 * client-visible; a team message is the internal side of the thread.
 */
export async function mirrorChangeRequestMessage(
  tx: Queryable,
  input: {
    teamId: string;
    changeRequestId: string;
    projectId: string;
    clientId: string;
    side: "team" | "client";
    userId?: string | null;
    contactId?: string | null;
    authorName: string;
    body: string;
  }
): Promise<string> {
  const threadId = await ensureThread(tx, {
    teamId: input.teamId,
    projectId: input.projectId,
    clientId: input.clientId,
    context: { type: "change_request", ref_id: input.changeRequestId },
    userId: input.side === "team" ? input.userId : null,
    contactId: input.side === "client" ? input.contactId : null,
  });
  await lockThreadForPosting(tx, threadId);
  await tx.query(
    `INSERT INTO client_portal_thread_messages (thread_id, visibility, author_side, author_user_id, author_contact_id, author_name, body, created_at)
     VALUES ($1, 'client', $2, $3, $4, $5, $6, clock_timestamp())`,
    [
      threadId,
      input.side === "team" ? "internal" : "client",
      input.side === "team" ? (input.userId ?? null) : null,
      input.side === "client" ? (input.contactId ?? null) : null,
      input.authorName,
      input.body,
    ]
  );
  return threadId;
}

/** Active client users on the project, optionally narrowed to given ids. */
export async function activeProjectContacts(
  q: Queryable,
  teamId: string,
  clientId: string,
  projectId: string,
  onlyIds?: string[]
): Promise<Array<{ id: string; name: string }>> {
  const result = await q.query(
    `SELECT u.id, u.name
       FROM (${USER_VIEW_SQL}) u
      WHERE u.client_id = $2 AND u.status_key = 'active'
        AND ${CONTACT_CAN_OPEN_PROJECT_SQL("u.id", "$3")}
        AND ($4::uuid[] IS NULL OR u.id = ANY($4::uuid[]))
      ORDER BY u.name`,
    [teamId, clientId, projectId, onlyIds ?? null]
  );
  return result.rows.map(row => ({ id: row.id as string, name: row.name as string }));
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PostMessageInput {
  visibility?: string;
  text?: string;
  mention_ids?: string[];
  /** Project members (user ids) mentioned in an internal comment. Rejected on a client-visible message. */
  mention_user_ids?: string[];
  /**
   * Narrows who is notified to these client users (plus anyone mentioned). The thread stays readable
   * by every client user on the project. Empty or omitted notifies everyone on the project.
   */
  notify_contact_ids?: string[];
  /** Ids of project files this staff member already uploaded (presign + confirm) for this message. */
  attachment_file_ids?: string[];
}

const truncate = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 3)}...` : value);

/** Validates the shape and number of attached file ids before anything is read or written. */
function parseAttachmentIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some(id => typeof id !== "string" || !UUID_PATTERN.test(id))) {
    throw badRequest("Attachments are invalid", "INVALID_ATTACHMENTS");
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length > THREAD_MAX_ATTACHMENTS) {
    throw badRequest(`You can attach at most ${THREAD_MAX_ATTACHMENTS} files`, "TOO_MANY_ATTACHMENTS");
  }
  return ids;
}

/**
 * Reads the files being attached. Each must be a confirmed upload on this project by this same staff
 * member, not already attached to another message, and within the size limit.
 */
async function loadMessageAttachments(
  tx: Queryable,
  input: { teamId: string; userId: string; projectId: string; ids: string[] }
): Promise<Array<{ id: string; name: string; type: string; size: number }>> {
  if (input.ids.length === 0) return [];
  const result = await tx.query(
    `SELECT pf.id, pf.name, pf.type, pf.size::float AS size
       FROM project_files pf
      WHERE pf.id = ANY($1::uuid[]) AND pf.team_id = $2 AND pf.project_id = $3 AND pf.status = 'active'
        AND pf.uploaded_by_side = 'team' AND pf.uploaded_by = $4
        AND NOT EXISTS (SELECT 1 FROM client_portal_thread_message_attachments a WHERE a.file_id = pf.id)`,
    [input.ids, input.teamId, input.projectId, input.userId]
  );
  if (result.rows.length !== input.ids.length) {
    throw badRequest("One of the attached files could not be found. Upload it again.", "INVALID_ATTACHMENTS");
  }
  if (result.rows.some(row => row.size > THREAD_MAX_ATTACHMENT_BYTES)) {
    throw badRequest("Each attachment can be at most 100 MB", "ATTACHMENT_TOO_LARGE");
  }
  return result.rows.map(row => ({ id: row.id, name: row.name, type: String(row.type ?? "").toLowerCase(), size: row.size }));
}

/**
 * Posts a staff message. The composer states its audience: a client-visible message reaches the
 * client users on the project (and may mention some of them), an internal comment reaches no client
 * and cannot carry mentions. A client-visible message cannot be posted to a thread whose linked item
 * is Internal Only.
 */
export async function postStaffMessage(input: {
  scope: DiscussionScope;
  actor: AuditActor;
  threadId: string;
  body: PostMessageInput;
}) {
  const { scope, threadId, body } = input;
  const teamId = scope.teamId;
  const userId = scope.userId;
  // The body is rich text. Sanitize first; the visible text is what is checked and previewed.
  const text = sanitizeDiscussionHtml((body.text ?? "").trim());
  const plainText = htmlToPlainText(text);
  const attachmentIds = parseAttachmentIds(body.attachment_file_ids);
  // A message can be just files, so the text may be empty when something is attached.
  if (!plainText && attachmentIds.length === 0) throw badRequest("Write a message to send", "MISSING_FIELDS");
  if (plainText.length > 5000) throw badRequest("A message can be at most 5000 characters");
  if (text.length > 30000) throw badRequest("This message is too large to send");
  if (body.visibility !== "client" && body.visibility !== "internal") throw badRequest("Choose who can see this message");
  const visibility = body.visibility as MessageVisibility;

  const mentionIds = Array.from(new Set(body.mention_ids ?? []));
  if (visibility === "internal" && mentionIds.length > 0) {
    throw badRequest("An internal comment cannot mention a client user", "MENTION_NOT_ALLOWED");
  }
  const mentionUserIds = Array.from(new Set(body.mention_user_ids ?? []));
  if (visibility === "client" && mentionUserIds.length > 0) {
    throw badRequest("A client-visible message cannot mention a team member", "MENTION_NOT_ALLOWED");
  }
  if (!mentionUserIds.every(id => UUID_PATTERN.test(id))) throw badRequest("Choose who to mention from the list", "INVALID_MENTION");
  const notifyIds = Array.from(new Set(body.notify_contact_ids ?? []));
  if (!notifyIds.every(id => UUID_PATTERN.test(id))) throw badRequest("Choose who to notify from the list", "INVALID_RECIPIENT");
  if (visibility === "internal" && notifyIds.length > 0) {
    throw badRequest("An internal comment cannot notify a client user", "NOTIFY_NOT_ALLOWED");
  }

  const result = await withTransaction(async tx => {
    // Check scope first (and acquire the project/client lock) inside the transaction so someone
    // removed from the project or revoked as account owner while waiting cannot post.
    const initial = await getThread(tx, scope, threadId);
    const isGeneral = initial.context.type === "client";

    if (isGeneral) {
      const clientLock = await tx.query(
        `SELECT deleted_at FROM clients WHERE id = $1 AND team_id = $2 FOR NO KEY UPDATE`,
        [initial.organization_id, teamId]
      );
      if (clientLock.rows.length === 0 || clientLock.rows[0].deleted_at !== null) {
        throw conflict("This client has been deleted. You cannot post to this conversation.", "CLIENT_DELETED");
      }
      if (attachmentIds.length > 0) {
        throw badRequest("Attachments are not supported in the General conversation", "INVALID_ATTACHMENTS");
      }
    } else if (visibility === "client" && initial.project_id) {
      await holdProjectClient(tx, initial.project_id);
    }

    const thread = await getThread(tx, scope, threadId);
    if (!isGeneral && visibility === "client" && thread.client_changed) {
      throw conflict(
        "This project no longer belongs to this client, so they cannot see this thread. Post an internal comment instead.",
        "THREAD_OF_OTHER_CLIENT"
      );
    }
    if (!isGeneral && visibility === "client" && thread.hidden_from_client) {
      throw conflict(
        "The linked item is Internal Only, so the client cannot see this thread. Post an internal comment or share the item first.",
        "THREAD_HIDDEN"
      );
    }

    const files = isGeneral
      ? []
      : await loadMessageAttachments(tx, {
          teamId,
          userId,
          projectId: thread.project_id as string,
          ids: attachmentIds,
        });

    let mentioned: Array<{ id: string; name: string }> = [];
    if (mentionIds.length > 0) {
      mentioned = isGeneral
        ? await activeClientContacts(tx, teamId, thread.organization_id, mentionIds)
        : await activeProjectContacts(tx, teamId, thread.organization_id, thread.project_id as string, mentionIds);
      if (mentioned.length !== mentionIds.length) {
        throw badRequest(
          isGeneral
            ? "You can only mention active client users of this client"
            : "You can only mention active client users on this project",
          "INVALID_MENTION"
        );
      }
    }

    let mentionedMembers: Array<{ id: string; name: string }> = [];
    if (mentionUserIds.length > 0) {
      mentionedMembers = isGeneral
        ? await activeGeneralStaffMembers(tx, teamId, thread.organization_id, mentionUserIds)
        : await activeProjectMembers(tx, teamId, thread.project_id as string, { threadId, onlyIds: mentionUserIds });
      if (mentionedMembers.length !== mentionUserIds.length) {
        throw badRequest(
          "You can only mention staff who can open this conversation",
          "INVALID_MENTION"
        );
      }
    }

    // The request is updated below. Lock it before the thread, in the same order as a reply posted on the
    // request itself, so the two cannot deadlock.
    if (visibility === "client" && thread.context.type === "change_request" && thread.context.ref_id) {
      await tx.query(`SELECT 1 FROM client_portal_change_requests WHERE id = $1 FOR UPDATE`, [thread.context.ref_id]);
    }
    await lockThreadForPosting(tx, threadId);
    const inserted = await tx.query(
      `INSERT INTO client_portal_thread_messages
         (thread_id, visibility, author_side, author_user_id, author_name, body, mentioned_contact_ids, mentioned_user_ids, created_at)
       VALUES ($1, $2, 'internal', $3, $4, $5, $6::uuid[], $7::uuid[], clock_timestamp())
       RETURNING id, created_at`,
      [
        threadId,
        visibility,
        userId,
        input.actor.name,
        text || "<p></p>",
        mentioned.map(person => person.id),
        mentionedMembers.map(person => person.id),
      ]
    );

    // A client-visible message on a change request's thread is also the team's response on the request.
    if (visibility === "client" && thread.context.type === "change_request" && thread.context.ref_id) {
      if (text.length > 5000) throw badRequest("A message on a change request can contain at most 5000 characters including formatting");
      await tx.query(
        `INSERT INTO client_portal_change_request_messages (change_request_id, from_side, author_user_id, author_name, body)
         VALUES ($1, 'team', $2, $3, $4)`,
        [thread.context.ref_id, userId, input.actor.name, text || "<p></p>"]
      );
      await tx.query(`UPDATE client_portal_change_requests SET response = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [
        thread.context.ref_id,
        text || "<p></p>",
      ]);
    }

    const attachments: ThreadAttachmentView[] = [];
    for (const file of files) {
      const row = await tx.query(
        `INSERT INTO client_portal_thread_message_attachments (message_id, file_id, file_name, file_type, size)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [inserted.rows[0].id, file.id, file.name, file.type, file.size]
      );
      attachments.push({ id: row.rows[0].id, file_id: file.id, name: file.name, type: file.type, size: file.size });
    }
    // Files are uploaded Internal Only. A client-visible message shares what it carries, and says so in
    // the audit log; an internal comment's files stay Internal Only.
    if (visibility === "client" && files.length > 0) {
      const shared = await tx.query(
        // Only the version that is attached (the current one) is shared, never the file's earlier drafts.
        `UPDATE project_files SET portal_visibility = 'client', first_shared_version = current_version
          WHERE id = ANY($1::uuid[]) AND portal_visibility <> 'client' RETURNING id, name`,
        [files.map(file => file.id)]
      );
      for (const file of shared.rows) {
        await recordAuditEvent(tx, {
          teamId,
          event: "Entity made Client Visible",
          actor: input.actor,
          clientId: thread.organization_id,
          projectId: thread.project_id,
          targetType: "file",
          targetId: file.id,
          targetLabel: `File: ${file.name}`,
        });
      }
    }

    // Who is notified: the chosen people and anyone mentioned, or everyone eligible when neither is
    // given. For General, a client with no active portal users can still receive the message (they
    // read it once activated).
    const narrowedIds = Array.from(new Set([...notifyIds, ...mentioned.map(person => person.id)]));
    let audience: Array<{ id: string; name: string }> = [];
    if (visibility === "client") {
      audience = isGeneral
        ? await activeClientContacts(tx, teamId, thread.organization_id, narrowedIds.length > 0 ? narrowedIds : undefined)
        : await activeProjectContacts(
            tx,
            teamId,
            thread.organization_id,
            thread.project_id as string,
            narrowedIds.length > 0 ? narrowedIds : undefined
          );
      if (narrowedIds.length > 0 && audience.length !== narrowedIds.length) {
        throw badRequest(
          isGeneral
            ? "You can only notify active client users of this client"
            : "You can only notify active client users on this project",
          "INVALID_RECIPIENT"
        );
      }
    }

    return {
      thread,
      isGeneral,
      messageId: inserted.rows[0].id as string,
      createdAt: inserted.rows[0].created_at as string,
      mentioned,
      mentionedMembers,
      audience,
      attachments,
      isNarrowed: narrowedIds.length > 0,
    };
  });

  // Never the author, and a failure here must not undo the message.
  const membersToNotify = result.mentionedMembers.filter(person => person.id !== userId);
  if (membersToNotify.length > 0) {
    void notifyMentionedMembers({
      teamId,
      projectId: result.thread.project_id,
      threadId,
      authorName: input.actor.name,
      projectName: result.isGeneral ? `${result.thread.organization_name} (General)` : (result.thread.project_name ?? ""),
      text: plainText,
      userIds: membersToNotify.map(person => person.id),
    });
  }

  if (visibility === "client" && result.audience.length > 0) {
    void notifyClientUsers({
      teamId,
      clientId: result.thread.organization_id,
      projectId: result.thread.project_id,
      type: "discussion",
      title: result.isGeneral
        ? `New message from ${input.actor.name}`
        : `New message in ${result.thread.project_name}`,
      message: !plainText
        ? `Sent ${result.attachments.length} attachment${result.attachments.length === 1 ? "" : "s"}`
        : plainText.length > 140
          ? `${plainText.slice(0, 137)}...`
          : plainText,
      referenceId: threadId,
      emailEvent: "comment_or_reply",
      portalPath: result.isGeneral ? `/discussions?thread=${threadId}` : `/discussions/${threadId}`,
      ...(result.isNarrowed ? { onlyContactIds: result.audience.map(person => person.id) } : {}),
    });
  }

  return {
    message: {
      id: result.messageId,
      author: input.actor.name,
      side: "internal" as const,
      visibility,
      text,
      at: result.createdAt,
      mentions: [...result.mentioned, ...result.mentionedMembers].map(person => person.name),
      attachments: result.attachments,
      mine: true,
      edited: false,
      deleted: false,
      reply_to: null,
      reactions: [],
    },
    // Names of the client users who will be notified. Empty for an internal comment.
    notified: result.audience.map(person => person.name),
  };
}


export interface StartThreadInput {
  project_id?: string | null;
  /** The client this is meant for. Required for General; refused for project threads when the project moved. */
  organization_id?: string;
  context?: { type?: string; ref_id?: string | null };
  message?: string;
  /** Narrows who is notified of the first message. Omitted or empty notifies everyone eligible. */
  notify_contact_ids?: string[];
  /** Files the first message carries (already uploaded to the project). Not allowed for General. */
  attachment_file_ids?: string[];
}

/** Starts a discussion (or adds to the existing one for that context). The first message is always client-visible. */
export async function startThread(input: {
  scope: DiscussionScope;
  actor: AuditActor;
  body: StartThreadInput;
}): Promise<ThreadView> {
  const { scope, body } = input;
  const teamId = scope.teamId;
  const userId = scope.userId;

  if (!body.context?.type) throw badRequest("Choose what this discussion is about", "MISSING_FIELDS");

  if (body.context.type === "client") {
    const clientId = body.organization_id?.trim();
    if (!clientId || !UUID_PATTERN.test(clientId)) {
      throw badRequest("Choose a client for the General conversation", "MISSING_FIELDS");
    }
    const attachmentIds = parseAttachmentIds(body.attachment_file_ids);
    if (attachmentIds.length > 0) {
      throw badRequest("Attachments are not supported in the General conversation", "INVALID_ATTACHMENTS");
    }
    if (!(await canUseGeneralForClient(db, scope, clientId))) throw notFound("Client");
    // Checked before the conversation is created, so an empty message leaves nothing behind.
    if (!htmlToPlainText(sanitizeDiscussionHtml((body.message ?? "").trim()))) throw badRequest("Write a message to send", "MISSING_FIELDS");

    const recipientIds = Array.from(new Set(body.notify_contact_ids ?? []));
    if (recipientIds.length > 0) {
      const valid = recipientIds.every(id => UUID_PATTERN.test(id))
        ? await activeClientContacts(db, teamId, clientId, recipientIds)
        : [];
      if (valid.length !== recipientIds.length) {
        throw badRequest("You can only notify active client users of this client", "INVALID_RECIPIENT");
      }
    }

    const threadId = await withTransaction(async tx => {
      const clientLock = await tx.query(
        `SELECT deleted_at FROM clients WHERE id = $1 AND team_id = $2 FOR NO KEY UPDATE`,
        [clientId, teamId]
      );
      if (clientLock.rows.length === 0 || clientLock.rows[0].deleted_at !== null) {
        throw conflict("This client has been deleted. You cannot start a conversation.", "CLIENT_DELETED");
      }
      if (!(await canUseGeneralForClient(tx, scope, clientId))) throw notFound("Client");
      return ensureThread(tx, {
        teamId,
        projectId: null,
        clientId,
        context: { type: "client", ref_id: null },
        userId,
      });
    });

    await postStaffMessage({
      scope,
      actor: input.actor,
      threadId,
      body: {
        visibility: "client",
        text: body.message,
        notify_contact_ids: body.notify_contact_ids,
      },
    });

    return getThread(db, scope, threadId);
  }

  if (!body.project_id) throw badRequest("Choose a project and what it is about", "MISSING_FIELDS");

  const seesEverything = scope.isAdmin || (await isAccountOwnerOf(db, scope, "project", body.project_id));
  if (!seesEverything && (body.context.type === "approval" || body.context.type === "change_request")) {
    throw notFound("Discussion");
  }
  if (!(await canAccessProjectForDiscussions(db, scope, body.project_id))) throw notFound("Project");
  if (!seesEverything && body.context.type === "task") {
    if (!body.context.ref_id) throw badRequest("Choose a task", "MISSING_FIELDS");
    if (!(await canUserViewTask(scope.userId, body.context.ref_id))) throw notFound("Task");
  }

  const project = await getProjectRef(db, teamId, body.project_id);
  if (!project.clientId) throw badRequest("This project is not linked to a client", "PROJECT_HAS_NO_CLIENT");
  if (body.organization_id && String(body.organization_id).toLowerCase() !== project.clientId) {
    throw conflict("This project now belongs to another client. Choose the project again.", "PROJECT_CLIENT_CHANGED");
  }
  const portal = await db.query(`SELECT portal_enabled FROM project_client_settings WHERE project_id = $1`, [project.id]);
  if (portal.rows[0]?.portal_enabled !== true) {
    throw badRequest("Only a project with the Client Portal on can have a discussion", "PORTAL_OFF");
  }

  // Check the recipients before a thread is created, so a bad choice leaves nothing behind.
  const recipientIds = Array.from(new Set(body.notify_contact_ids ?? []));
  if (recipientIds.length > 0) {
    const valid = recipientIds.every(id => UUID_PATTERN.test(id))
      ? await activeProjectContacts(db, teamId, project.clientId, project.id, recipientIds)
      : [];
    if (valid.length !== recipientIds.length) {
      throw badRequest("You can only notify active client users on this project", "INVALID_RECIPIENT");
    }
  }

  const threadId = await withTransaction(async tx =>
    ensureThread(tx, {
      teamId,
      projectId: project.id,
      clientId: project.clientId as string,
      context: { type: body.context!.type as ThreadContextType, ref_id: body.context!.ref_id ?? null },
      userId,
    })
  );

  await postStaffMessage({
    scope,
    actor: input.actor,
    threadId,
    body: {
      visibility: "client",
      text: body.message,
      notify_contact_ids: body.notify_contact_ids,
      attachment_file_ids: body.attachment_file_ids,
    },
  });

  return getThread(db, scope, threadId);
}


/**
 * Toggles an emoji reaction on a thread message by an internal staff user.
 * The message must belong to a thread visible to `scope` and must not be deleted.
 */
export async function toggleStaffMessageReaction(
  scope: DiscussionScope,
  actorName: string,
  messageId: string,
  rawEmoji: unknown
): Promise<ThreadMessageReactionView[]> {
  if (!messageId || typeof messageId !== "string" || !UUID_PATTERN.test(messageId)) {
    throw badRequest("Invalid message id", "INVALID_MESSAGE");
  }

  const emoji = typeof rawEmoji === "string" ? rawEmoji.trim() : "";
  if (!emoji || emoji.length > 32) {
    throw badRequest("Please choose a valid emoji", "INVALID_EMOJI");
  }

  const values: unknown[] = [messageId, scope.teamId];
  const accessSql = buildThreadAccessSql(scope, values);
  const messageResult = await db.query(
    `SELECT m.id, m.thread_id, m.deleted_at
       FROM client_portal_thread_messages m
       JOIN client_portal_threads th ON th.id = m.thread_id
       LEFT JOIN projects p ON p.id = th.project_id
       JOIN clients c ON c.id = th.client_id
      WHERE m.id = $1
        AND m.visibility <> 'client_only'
        AND th.organization_team_id = $2
        AND ${accessSql}`,
    values
  );

  if (messageResult.rows.length === 0) {
    throw notFound("Message");
  }

  if (messageResult.rows[0].deleted_at) {
    throw badRequest("Cannot react to a deleted message", "MESSAGE_DELETED");
  }

  return withTransaction(async tx => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`reaction:${messageId}:${scope.userId}`]);

    const existing = await tx.query(
      `SELECT id, emoji FROM client_portal_thread_message_reactions
        WHERE message_id = $1 AND user_id = $2`,
      [messageId, scope.userId]
    );

    if (existing.rows.length > 0) {
      const currentReaction = existing.rows[0];
      if (currentReaction.emoji === emoji) {
        // Same emoji: toggle off (remove reaction)
        await tx.query(
          `DELETE FROM client_portal_thread_message_reactions WHERE id = $1`,
          [currentReaction.id]
        );
      } else {
        // Different emoji: switch reaction (replace previous emoji)
        await tx.query(
          `UPDATE client_portal_thread_message_reactions
              SET emoji = $1, created_at = CURRENT_TIMESTAMP
            WHERE id = $2`,
          [emoji, currentReaction.id]
        );
      }
    } else {
      await tx.query(
        `INSERT INTO client_portal_thread_message_reactions
           (message_id, reactor_side, user_id, reactor_name, emoji)
         VALUES ($1, 'internal', $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [messageId, scope.userId, actorName, emoji]
      );
    }

    const updated = await tx.query(
      `SELECT COALESCE(json_agg(json_build_object(
                'emoji', r_grp.emoji,
                'count', r_grp.cnt,
                'has_reacted', r_grp.has_reacted,
                'users', r_grp.users
              ) ORDER BY r_grp.cnt DESC, r_grp.first_at), '[]'::json) AS reactions
         FROM (
           SELECT r.emoji,
                  COUNT(*)::int AS cnt,
                  BOOL_OR(r.user_id IS NOT DISTINCT FROM $2::uuid) AS has_reacted,
                  MIN(r.created_at) AS first_at,
                  json_agg(json_build_object(
                    'id', COALESCE(r.user_id, r.contact_id),
                    'name', r.reactor_name,
                    'side', r.reactor_side
                  ) ORDER BY r.created_at) AS users
             FROM client_portal_thread_message_reactions r
            WHERE r.message_id = $1
            GROUP BY r.emoji
         ) r_grp`,
      [messageId, scope.userId]
    );

    return updated.rows[0]?.reactions ?? [];
  });
}
