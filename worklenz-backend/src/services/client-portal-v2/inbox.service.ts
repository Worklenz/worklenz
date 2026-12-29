import { htmlToPlainText } from "../../shared/utils";
import { threadSelect } from "./discussions.service";
import { badRequest } from "./errors";
import { LastNudge, getLastNudges } from "./share-links.service";
import { Queryable } from "./types";

/**
 * The unified inbox (Clients redesign, phase 1): every open approval, change request, discussion and
 * sent quote, each saying who has to act next. The response shape is the contract in
 * worklenz-frontend/src/types/client-portal/v2/inbox.ts.
 */

export const INBOX_TYPES = ["approval", "change_request", "message", "quote"] as const;
export type InboxItemType = (typeof INBOX_TYPES)[number];

export type InboxSide = "you" | "client";

export type InboxReason =
  | "needs_estimate"
  | "needs_review"
  | "changes_requested"
  | "ready_to_convert"
  | "unread_message"
  | "needs_reply"
  | "awaiting_decision"
  | "awaiting_estimate_approval"
  | "awaiting_information"
  | "awaiting_reply"
  | "quote_sent";

export interface InboxState {
  side: InboxSide;
  reason: InboxReason;
}

const you = (reason: InboxReason): InboxState => ({ side: "you", reason });
const client = (reason: InboxReason): InboxState => ({ side: "client", reason });

/** Most rows read from each source. Items waiting on the team are read first, so they are cut last. */
export const INBOX_SOURCE_LIMIT = 200;

/**
 * Threads have no closed state, so a conversation the team answered last would stay "awaiting reply"
 * for ever. After this many days without an answer it leaves the inbox.
 */
export const AWAITING_REPLY_DAYS = 30;

/** draft was never sent; approved and cancelled are finished. */
export function approvalState(status: string): InboxState | null {
  if (status === "awaiting") return client("awaiting_decision");
  if (status === "changes_requested") return you("changes_requested");
  return null;
}

/**
 * in_progress is being worked on as a task, and completed, rejected and cancelled are finished. No
 * status means "the client is approving an estimate", so awaiting_estimate_approval is never emitted.
 */
export function changeRequestState(status: string, hasEstimate: boolean): InboxState | null {
  if (status === "submitted") return you("needs_review");
  if (status === "under_review") return you(hasEstimate ? "needs_review" : "needs_estimate");
  if (status === "approved") return you("ready_to_convert");
  if (status === "more_info") return client("awaiting_information");
  return null;
}

export interface ThreadFacts {
  /** The client wrote last and nobody on the team replied or marked it as done. */
  needsReply: boolean;
  /** This staff user has not opened it since. */
  unread: boolean;
  contextType: string;
  hiddenFromClient: boolean;
  /** Who wrote the latest client-visible message. */
  lastSide: string | null;
  /** Whether that message is within AWAITING_REPLY_DAYS. */
  isRecent: boolean;
}

/**
 * A client message waits on the whole team until someone replies or marks it as done; reading it is
 * not enough. Otherwise the client owes a reply when the team spoke
 * last, on a thread the client can see. Approval and change request threads are skipped there: the
 * approval or request is already listed with its own state.
 */
export function threadState(thread: ThreadFacts): InboxState | null {
  if (thread.needsReply) return you(thread.unread ? "unread_message" : "needs_reply");
  if (thread.contextType === "approval" || thread.contextType === "change_request") return null;
  if (thread.lastSide === "internal" && thread.isRecent && !thread.hiddenFromClient) return client("awaiting_reply");
  return null;
}

/** Only a sent quote is open: a draft is not sent, and the rest are decided or expired. */
export function quoteState(status: string): InboxState | null {
  return status === "sent" ? client("quote_sent") : null;
}

export interface InboxItem {
  id: string;
  type: InboxItemType;
  side: InboxSide;
  reason: InboxReason;
  title: string;
  excerpt: string | null;
  ref: string | null;
  client_id: string;
  client_name: string;
  project_id: string | null;
  project_name: string | null;
  updated_at: string;
  /** The newest client-visible message of a conversation, for marking it as done. Null for other types. */
  last_message_id: string | null;
  /** The latest link or message someone on the team shared about this item. */
  last_nudge: LastNudge | null;
}

export interface InboxList {
  items: InboxItem[];
  counts: Record<"all" | InboxItemType, number>;
}

export interface InboxQuery {
  type: InboxItemType | null;
  clientId: string | null;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validates the query string of GET /inbox. Anything unexpected is a 400. */
export function parseInboxQuery(query: Record<string, unknown>): InboxQuery {
  const { type, client_id } = query;
  const hasType = type !== undefined && type !== "";
  if (hasType && (typeof type !== "string" || !(INBOX_TYPES as readonly string[]).includes(type))) {
    throw badRequest("Invalid type");
  }
  const hasClient = client_id !== undefined && client_id !== "";
  if (hasClient && (typeof client_id !== "string" || !UUID_SHAPE.test(client_id))) {
    throw badRequest("Invalid client_id", "INVALID_ID");
  }
  return {
    type: hasType ? (type as InboxItemType) : null,
    clientId: hasClient ? (client_id as string) : null,
  };
}

// Every source joins the live client of this team, so a deleted client's items never show.
// `idsParam` holds the only clients the caller may see, or null for all of them.
const liveClientJoin = (clientIdSql: string, idsParam: string): string =>
  `JOIN clients lc ON lc.id = ${clientIdSql} AND lc.team_id = $1 AND lc.deleted_at IS NULL
     AND (${idsParam}::uuid[] IS NULL OR lc.id = ANY(${idsParam}::uuid[]))`;

const CLIENT_NAME_SQL = "COALESCE(NULLIF(TRIM(lc.company_name), ''), lc.name)";

// The project can since have moved to another client; somebody who sees only their own clients is not told its name.
const projectNameSql = (clientIdSql: string): string =>
  `CASE WHEN $4::uuid[] IS NULL OR p.client_id = ${clientIdSql} THEN p.name END`;

// $1 = team id, $2 = client id or null, $3 = row limit, $4 = the caller's clients or null.
const APPROVALS_SQL = `
  SELECT a.id, a.status, a.title, a.ref_no AS ref, a.client_id, ${CLIENT_NAME_SQL} AS client_name,
         a.project_id, ${projectNameSql("a.client_id")} AS project_name, a.updated_at,
         CASE WHEN a.status = 'changes_requested' THEN COALESCE(NULLIF(rev.comment, ''), a.instructions)
              ELSE a.instructions END AS excerpt,
         COUNT(*) OVER()::int AS total_count
    FROM client_portal_approvals a
    ${liveClientJoin("a.client_id", "$4")}
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN client_portal_approval_revisions rev ON rev.approval_id = a.id AND rev.revision = a.revision
   WHERE a.organization_team_id = $1 AND ($2::uuid IS NULL OR a.client_id = $2::uuid)
     AND a.status IN ('awaiting', 'changes_requested')
   ORDER BY (a.status = 'changes_requested') DESC, a.updated_at DESC, a.id
   LIMIT $3
`;

const CHANGE_REQUESTS_SQL = `
  SELECT r.id, r.status, r.title, r.cr_no AS ref, r.client_id, ${CLIENT_NAME_SQL} AS client_name,
         r.project_id, ${projectNameSql("r.client_id")} AS project_name,
         GREATEST(r.updated_at, lm.created_at) AS updated_at,
         COALESCE(lm.body, r.description) AS excerpt,
         (r.estimate_hours IS NOT NULL OR r.estimate_cost IS NOT NULL) AS has_estimate,
         COUNT(*) OVER()::int AS total_count
    FROM client_portal_change_requests r
    ${liveClientJoin("r.client_id", "$4")}
    JOIN projects p ON p.id = r.project_id
    LEFT JOIN LATERAL (
      SELECT m.body, m.created_at FROM client_portal_change_request_messages m
       WHERE m.change_request_id = r.id ORDER BY m.created_at DESC LIMIT 1
    ) lm ON TRUE
   WHERE r.organization_team_id = $1 AND ($2::uuid IS NULL OR r.client_id = $2::uuid)
     AND r.status IN ('submitted', 'under_review', 'more_info', 'approved')
   ORDER BY (r.status <> 'more_info') DESC, GREATEST(r.updated_at, lm.created_at) DESC, r.id
   LIMIT $3
`;

// $1 = team id, $2 = staff user id (as threadSelect expects), $3 = client id or null, $4 = row limit,
// $5 = the caller's clients or null.
const THREADS_SQL = `
  SELECT u.id, u.context_label AS title, u.ref_no AS ref, u.client_id, ${CLIENT_NAME_SQL} AS client_name,
         u.project_id, u.project_name, u.context_type, u.unread, u.needs_reply, u.hidden_from_client,
         lm.id AS last_message_id, lm.body AS excerpt, lm.author_side AS last_side,
         COALESCE(lm.created_at, u.created_at) AS updated_at,
         COALESCE(lm.created_at > NOW() - INTERVAL '${AWAITING_REPLY_DAYS} days', FALSE) AS is_recent,
         COUNT(*) OVER()::int AS total_count
    FROM (${threadSelect("$5::uuid[] IS NOT NULL")}) u
    ${liveClientJoin("u.client_id", "$5")}
    LEFT JOIN LATERAL (
      SELECT m.id, m.body, m.author_side, m.created_at FROM client_portal_thread_messages m
       WHERE m.thread_id = u.id AND m.visibility = 'client' AND m.deleted_at IS NULL
       ORDER BY m.created_at DESC, m.id DESC LIMIT 1
    ) lm ON TRUE
   WHERE ($3::uuid IS NULL OR u.client_id = $3::uuid)
     AND (u.needs_reply
          OR (u.context_type NOT IN ('approval', 'change_request')
              AND u.hidden_from_client IS NOT TRUE
              AND lm.author_side = 'internal'
              AND lm.created_at > NOW() - INTERVAL '${AWAITING_REPLY_DAYS} days'))
   ORDER BY u.needs_reply DESC, lm.created_at DESC NULLS LAST, u.id
   LIMIT $4
`;

// A quote has no project of its own; it has one only through the change request it was raised for.
const QUOTES_SQL = `
  SELECT qt.id, qt.status, COALESCE(NULLIF(TRIM(qt.project_name), ''), qt.quote_no) AS title, qt.quote_no AS ref,
         qt.client_id, ${CLIENT_NAME_SQL} AS client_name,
         p.id AS project_id, COALESCE(${projectNameSql("qt.client_id")}, NULLIF(TRIM(qt.project_name), '')) AS project_name,
         qt.updated_at, qt.notes AS excerpt,
         COUNT(*) OVER()::int AS total_count
    FROM client_portal_quotes qt
    ${liveClientJoin("qt.client_id", "$4")}
    LEFT JOIN client_portal_change_requests r ON r.id = qt.change_request_id AND r.organization_team_id = $1
    LEFT JOIN projects p ON p.id = r.project_id
   WHERE qt.organization_team_id = $1 AND ($2::uuid IS NULL OR qt.client_id = $2::uuid)
     AND qt.status = 'sent'
   ORDER BY qt.updated_at DESC, qt.id
   LIMIT $3
`;

const excerptOf = (value: unknown): string | null => {
  const text = htmlToPlainText(typeof value === "string" ? value : "").trim();
  if (!text) return null;
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
};

const toItem = (type: InboxItemType, row: any, state: InboxState): InboxItem => ({
  id: row.id,
  type,
  side: state.side,
  reason: state.reason,
  title: row.title,
  excerpt: excerptOf(row.excerpt),
  ref: row.ref ?? null,
  client_id: row.client_id,
  client_name: row.client_name,
  project_id: row.project_id ?? null,
  project_name: row.project_name ?? null,
  updated_at: new Date(row.updated_at).toISOString(),
  last_message_id: row.last_message_id ?? null,
  last_nudge: null,
});

/** `you` first, then `client`; newest first within each. */
const compareItems = (a: InboxItem, b: InboxItem): number => {
  if (a.side !== b.side) return a.side === "you" ? -1 : 1;
  return b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id);
};

export async function getInbox(
  q: Queryable,
  teamId: string,
  userId: string,
  query: InboxQuery,
  /** Only these clients; null for all of them. */
  clientIds: string[] | null = null
): Promise<InboxList> {
  const values = [teamId, query.clientId, INBOX_SOURCE_LIMIT, clientIds];
  const [approvals, changeRequests, threads, quotes] = await Promise.all([
    q.query(APPROVALS_SQL, values),
    q.query(CHANGE_REQUESTS_SQL, values),
    q.query(THREADS_SQL, [teamId, userId, query.clientId, INBOX_SOURCE_LIMIT, clientIds]),
    q.query(QUOTES_SQL, values),
  ]);

  const sources: Record<InboxItemType, { rows: any[]; state: (row: any) => InboxState | null }> = {
    approval: { rows: approvals.rows, state: row => approvalState(row.status) },
    change_request: { rows: changeRequests.rows, state: row => changeRequestState(row.status, row.has_estimate === true) },
    message: {
      rows: threads.rows,
      state: row =>
        threadState({
          needsReply: row.needs_reply === true,
          unread: row.unread === true,
          contextType: row.context_type,
          hiddenFromClient: row.hidden_from_client === true,
          lastSide: row.last_side ?? null,
          isRecent: row.is_recent === true,
        }),
    },
    quote: { rows: quotes.rows, state: row => quoteState(row.status) },
  };

  const counts: InboxList["counts"] = { all: 0, approval: 0, change_request: 0, message: 0, quote: 0 };
  const items: InboxItem[] = [];
  for (const type of INBOX_TYPES) {
    const source = sources[type];
    // The true total, even when the rows were cut at the limit.
    counts[type] = source.rows[0]?.total_count ?? 0;
    counts.all += counts[type];
    if (query.type && query.type !== type) continue;
    for (const row of source.rows) {
      const state = source.state(row);
      if (state) items.push(toItem(type, row, state));
    }
  }

  const nudges = await getLastNudges(q, teamId, items.filter(item => item.side === "client").map(item => item.id));
  for (const item of items) item.last_nudge = nudges.get(item.id) ?? null;

  return { items: items.sort(compareItems), counts };
}
