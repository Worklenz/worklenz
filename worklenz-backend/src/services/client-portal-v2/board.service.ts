import { htmlToPlainText } from "../../shared/utils";
import { threadSelect } from "./discussions.service";
import { badRequest, notFound } from "./errors";
import { containsPattern } from "./list-params";
import { USER_STATE_SQL } from "./organizations.service";
import { projectOpenForPortalSql } from "./scope";
import { Queryable } from "./types";

/**
 * The Clients board and the client hub header (Clients redesign, phase 1): one row per live client
 * with who looks after it, what happened last, what is waiting on the team, what is owed and what
 * comes next. Everything is computed in one set-based query, because the list sorts and filters on
 * those figures before it can paginate.
 *
 * The response shape is the contract in worklenz-frontend/src/types/client-portal/v2/board.ts.
 */

export const BOARD_FILTERS = ["active", "attention", "all"] as const;
export type ClientBoardFilter = (typeof BOARD_FILTERS)[number];

export type ClientBoardSort =
  | "recent_activity"
  | "waiting_on_you"
  | "outstanding"
  | "overdue"
  | "hours"
  | "next_date"
  | "client_since"
  | "name";

type Direction = "ASC" | "DESC";

/**
 * The sort allow-list: the column each key orders by and its natural direction. A client value only
 * ever selects an entry here; it is never written into SQL.
 */
export const BOARD_SORTS: Record<ClientBoardSort, { column: string; direction: Direction }> = {
  recent_activity: { column: "f.activity_at", direction: "DESC" },
  waiting_on_you: { column: "f.waiting_on_you", direction: "DESC" },
  // The largest single-currency amount; currencies are never added together.
  outstanding: { column: "f.top_outstanding", direction: "DESC" },
  // Longest overdue first, which is the oldest due date.
  overdue: { column: "f.overdue_since", direction: "ASC" },
  hours: { column: "f.hours_this_month", direction: "DESC" },
  next_date: { column: "f.next_on", direction: "ASC" },
  client_since: { column: "f.created_at", direction: "DESC" },
  name: { column: "LOWER(f.name)", direction: "ASC" },
};

const FILTER_SQL: Record<ClientBoardFilter, string> = {
  active: "f.is_active",
  attention: "f.needs_attention",
  all: "TRUE",
};

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_SEARCH_LENGTH = 200;

export interface ClientBoardRow {
  id: string;
  name: string;
  portal_status: "none" | "invited" | "active" | "inactive";
  /** `is_active` is false once the member is deactivated: they stay the owner until someone changes it. */
  account_owner: { team_member_id: string; name: string; avatar_url: string | null; is_active: boolean } | null;
  primary_contact: { name: string; email: string | null; phone: string | null } | null;
  last_activity: { at: string; kind: string; title: string } | null;
  active_projects: number;
  hours_this_month: number;
  waiting_on_you: number;
  outstanding: Array<{ currency: string; amount: number }>;
  overdue_since: string | null;
  open_quotes: Array<{ currency: string; amount: number }>;
  next_date: { date: string; kind: "milestone" | "invoice_due" | "approval_due" | "project_end"; title: string } | null;
  created_at: string;
}

export interface ClientBoardList {
  items: ClientBoardRow[];
  total: number;
  page: number;
  limit: number;
  counts: Record<ClientBoardFilter, number>;
}

export interface ClientBoardQuery {
  filter: ClientBoardFilter;
  sort: ClientBoardSort;
  reverse: boolean;
  search: string;
  page: number;
  limit: number;
}

const queryText = (value: unknown, name: string): string | undefined => {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") throw badRequest(`Invalid ${name}`);
  return value;
};

const positiveInteger = (value: unknown, name: string, fallback: number): number => {
  const text = queryText(value, name);
  if (text === undefined) return fallback;
  if (!/^\d{1,6}$/.test(text) || Number(text) < 1) throw badRequest(`${name} must be a positive whole number`);
  return Number(text);
};

/** Validates the query string of GET /board. Anything unexpected is a 400. */
export function parseBoardQuery(query: Record<string, unknown>): ClientBoardQuery {
  const filter = queryText(query.filter, "filter") ?? "active";
  if (!(BOARD_FILTERS as readonly string[]).includes(filter)) throw badRequest("Invalid filter");

  const sort = queryText(query.sort, "sort") ?? "recent_activity";
  if (!Object.prototype.hasOwnProperty.call(BOARD_SORTS, sort)) throw badRequest("Invalid sort");

  const reverse = queryText(query.reverse, "reverse") ?? "false";
  if (reverse !== "true" && reverse !== "false") throw badRequest("reverse must be true or false");

  const search = (queryText(query.search, "search") ?? "").trim();
  if (search.length > MAX_SEARCH_LENGTH) throw badRequest(`Search can be at most ${MAX_SEARCH_LENGTH} characters`);

  return {
    filter: filter as ClientBoardFilter,
    sort: sort as ClientBoardSort,
    reverse: reverse === "true",
    search,
    page: positiveInteger(query.page, "page", 1),
    limit: Math.min(positiveInteger(query.limit, "limit", DEFAULT_LIMIT), MAX_LIMIT),
  };
}

/** Sent invoices that still have money owed on them (the same rule the organizations list uses). */
const UNPAID_INVOICE_SQL = `i.deleted_at IS NULL AND i.status IN ('sent', 'pending', 'overdue')
  AND COALESCE(i.payment_status, '') <> 'paid'`;

/**
 * Common table expressions ending in `board`, one row per live client of the team.
 * $1 = team id, $2 = staff user id (unread messages are per person). `scopeSql` narrows the clients
 * (a search or a single id) before anything is aggregated; it may use $3 and up.
 */
const boardCtes = (scopeSql: string): string => `
  WITH scoped AS (
    SELECT c.id,
           COALESCE(NULLIF(TRIM(c.company_name), ''), c.name) AS name,
           c.status AS client_status, c.created_at, c.account_owner_id, c.contact_person, c.email, c.phone
      FROM clients c
     WHERE c.team_id = $1 AND c.deleted_at IS NULL ${scopeSql}
  ),
  client_projects AS (
    SELECT p.id, p.client_id, p.name, p.end_date,
           (${projectOpenForPortalSql("p")}
             AND COALESCE(ps.name, '') NOT IN ('Completed', 'Cancelled')) AS is_open
      FROM projects p
      JOIN scoped s ON s.id = p.client_id
      LEFT JOIN sys_project_statuses ps ON ps.id = p.status_id
     WHERE p.team_id = $1
  ),
  project_counts AS (
    SELECT client_id, COUNT(*) FILTER (WHERE is_open)::int AS active_projects
      FROM client_projects GROUP BY client_id
  ),
  client_tasks AS (
    SELECT t.id, t.name, t.updated_at, t.archived, cp.client_id
      FROM tasks t
      JOIN client_projects cp ON cp.id = t.project_id
  ),
  month_hours AS (
    SELECT ct.client_id, ROUND(SUM(w.time_spent) / 3600.0, 2)::float AS hours
      FROM task_work_log w
      JOIN client_tasks ct ON ct.id = w.task_id
     WHERE w.created_at >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
     GROUP BY ct.client_id
  ),
  waiting AS (
    SELECT x.client_id, COUNT(*)::int AS n
      FROM (
        SELECT r.client_id FROM client_portal_change_requests r
         WHERE r.organization_team_id = $1 AND r.status IN ('submitted', 'under_review', 'approved')
        UNION ALL
        SELECT a.client_id FROM client_portal_approvals a
         WHERE a.organization_team_id = $1 AND a.status = 'changes_requested'
        UNION ALL
        SELECT u.client_id FROM (${threadSelect("FALSE")}) u WHERE u.needs_reply
      ) x
     GROUP BY x.client_id
  ),
  invoice_totals AS (
    SELECT i.client_id, COALESCE(i.currency, 'USD') AS currency,
           SUM(i.amount - COALESCE(i.paid_amount, 0))::float AS amount,
           MIN(i.due_date) FILTER (WHERE i.due_date < CURRENT_DATE AND i.amount > COALESCE(i.paid_amount, 0)) AS overdue_since
      FROM client_portal_invoices i
      JOIN scoped s ON s.id = i.client_id
     WHERE i.organization_team_id = $1 AND ${UNPAID_INVOICE_SQL}
     GROUP BY i.client_id, COALESCE(i.currency, 'USD')
    HAVING SUM(i.amount - COALESCE(i.paid_amount, 0)) > 0
  ),
  balances AS (
    SELECT client_id,
           json_agg(json_build_object('currency', currency, 'amount', amount) ORDER BY amount DESC, currency) AS outstanding,
           MAX(amount) AS top_outstanding,
           MIN(overdue_since) AS overdue_since
      FROM invoice_totals GROUP BY client_id
  ),
  quote_totals AS (
    SELECT qt.client_id, qt.currency, SUM(qt.amount)::float AS amount
      FROM client_portal_quotes qt
      JOIN scoped s ON s.id = qt.client_id
     WHERE qt.organization_team_id = $1 AND qt.status = 'sent'
     GROUP BY qt.client_id, qt.currency
  ),
  quotes AS (
    SELECT client_id,
           json_agg(json_build_object('currency', currency, 'amount', amount) ORDER BY amount DESC, currency) AS open_quotes
      FROM quote_totals GROUP BY client_id
  ),
  next_dates AS (
    SELECT DISTINCT ON (d.client_id) d.client_id, d.on_date, d.kind, d.title
      FROM (
        SELECT cp.client_id, m.target_date AS on_date, 'milestone' AS kind, m.name AS title
          FROM client_portal_milestones m
          JOIN client_projects cp ON cp.id = m.project_id AND cp.is_open
         WHERE m.team_id = $1 AND m.status <> 'completed' AND m.completed_at IS NULL
        UNION ALL
        SELECT i.client_id, i.due_date, 'invoice_due', i.invoice_no
          FROM client_portal_invoices i
          JOIN scoped s ON s.id = i.client_id
         WHERE i.organization_team_id = $1 AND ${UNPAID_INVOICE_SQL} AND i.amount > COALESCE(i.paid_amount, 0)
        UNION ALL
        SELECT a.client_id, a.due_date, 'approval_due', a.title
          FROM client_portal_approvals a
          JOIN scoped s ON s.id = a.client_id
         WHERE a.organization_team_id = $1 AND a.status = 'awaiting'
        UNION ALL
        SELECT cp.client_id, cp.end_date::date, 'project_end', cp.name
          FROM client_projects cp
         WHERE cp.is_open
      ) d
     WHERE d.on_date >= CURRENT_DATE
     ORDER BY d.client_id, d.on_date, d.kind, d.title
  ),
  activity AS (
    SELECT DISTINCT ON (e.client_id) e.client_id, e.at, e.kind, e.title
      FROM (
        SELECT ct.client_id, ct.updated_at AS at, 'task' AS kind, ct.name AS title
          FROM client_tasks ct WHERE ct.archived IS FALSE
        UNION ALL
        SELECT ct.client_id, tc.created_at, 'comment', ct.name
          FROM task_comments tc JOIN client_tasks ct ON ct.id = tc.task_id
        UNION ALL
        SELECT ct.client_id, w.created_at, 'time_log', ct.name
          FROM task_work_log w JOIN client_tasks ct ON ct.id = w.task_id
        UNION ALL
        SELECT cp.client_id, pf.created_at, 'file', pf.name
          FROM project_files pf JOIN client_projects cp ON cp.id = pf.project_id
         WHERE pf.team_id = $1 AND pf.status = 'active'
        UNION ALL
        SELECT th.client_id, m.created_at, 'message', LEFT(m.body, 1000)
          FROM client_portal_thread_messages m
          JOIN client_portal_threads th ON th.id = m.thread_id
          JOIN scoped s ON s.id = th.client_id
         WHERE th.organization_team_id = $1 AND m.visibility <> 'client_only' AND m.deleted_at IS NULL
        UNION ALL
        SELECT qt.client_id, qt.updated_at, 'quote', qt.quote_no
          FROM client_portal_quotes qt JOIN scoped s ON s.id = qt.client_id
         WHERE qt.organization_team_id = $1
        UNION ALL
        SELECT i.client_id, i.updated_at, 'invoice', i.invoice_no
          FROM client_portal_invoices i JOIN scoped s ON s.id = i.client_id
         WHERE i.organization_team_id = $1 AND i.deleted_at IS NULL
        UNION ALL
        SELECT a.client_id, a.updated_at, 'approval', a.title
          FROM client_portal_approvals a JOIN scoped s ON s.id = a.client_id
         WHERE a.organization_team_id = $1
        UNION ALL
        SELECT r.client_id, r.updated_at, 'change_request', r.title
          FROM client_portal_change_requests r JOIN scoped s ON s.id = r.client_id
         WHERE r.organization_team_id = $1
      ) e
     WHERE e.at IS NOT NULL
     ORDER BY e.client_id, e.at DESC, e.kind, e.title
  ),
  portal_users AS (
    SELECT cc.client_id,
           BOOL_OR((${USER_STATE_SQL}) = 'active') AS has_active,
           BOOL_OR((${USER_STATE_SQL}) = 'invited') AS has_invited
      FROM client_contacts cc
      JOIN scoped s ON s.id = cc.client_id
      LEFT JOIN client_users cu ON cu.id = cc.client_user_id
     GROUP BY cc.client_id
  ),
  primary_contacts AS (
    SELECT DISTINCT ON (cc.client_id) cc.client_id, cc.name, cc.email, cc.phone
      FROM client_contacts cc
      JOIN scoped s ON s.id = cc.client_id
     WHERE cc.role = 'admin' AND cc.disabled_at IS NULL
     ORDER BY cc.client_id, cc.created_at, cc.id
  ),
  board AS (
    SELECT s.id, s.name, s.client_status, s.created_at,
           COALESCE(pu.has_active, FALSE) AS has_active_user,
           COALESCE(pu.has_invited, FALSE) AS has_invited_user,
           om.id AS owner_id, ou.name AS owner_name, ou.avatar_url AS owner_avatar_url,
           (om.active IS TRUE) AS owner_is_active,
           COALESCE(pc.name, NULLIF(TRIM(s.contact_person), '')) AS contact_name,
           COALESCE(pc.email, s.email::text) AS contact_email,
           COALESCE(NULLIF(TRIM(pc.phone), ''), s.phone) AS contact_phone,
           act.at AS activity_at, act.kind AS activity_kind, act.title AS activity_title,
           COALESCE(prj.active_projects, 0) AS active_projects,
           COALESCE(mh.hours, 0)::float AS hours_this_month,
           COALESCE(w.n, 0) AS waiting_on_you,
           COALESCE(bal.outstanding, '[]'::json) AS outstanding,
           bal.top_outstanding,
           bal.overdue_since,
           COALESCE(qs.open_quotes, '[]'::json) AS open_quotes,
           nd.on_date AS next_on, nd.kind AS next_kind, nd.title AS next_title
      FROM scoped s
      LEFT JOIN team_members om ON om.id = s.account_owner_id AND om.team_id = $1
      LEFT JOIN users ou ON ou.id = om.user_id
      LEFT JOIN portal_users pu ON pu.client_id = s.id
      LEFT JOIN primary_contacts pc ON pc.client_id = s.id
      LEFT JOIN activity act ON act.client_id = s.id
      LEFT JOIN project_counts prj ON prj.client_id = s.id
      LEFT JOIN month_hours mh ON mh.client_id = s.id
      LEFT JOIN waiting w ON w.client_id = s.id
      LEFT JOIN balances bal ON bal.client_id = s.id
      LEFT JOIN quotes qs ON qs.client_id = s.id
      LEFT JOIN next_dates nd ON nd.client_id = s.id
  )
`;

// Dates leave the database as text so no time zone conversion can move them by a day.
const ROW_COLUMNS = (alias: string): string => `
  ${alias}.*, ${alias}.overdue_since::text AS overdue_since_text, ${alias}.next_on::text AS next_on_text
`;

const toIso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value));

const money = (value: unknown): Array<{ currency: string; amount: number }> =>
  Array.isArray(value)
    ? value.map(entry => ({ currency: String(entry.currency), amount: Number(entry.amount) || 0 }))
    : [];

const activityTitle = (kind: string, title: string | null): string => {
  if (kind !== "message") return title ?? "";
  const text = htmlToPlainText(title ?? "");
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
};

const portalStatusOf = (row: any): ClientBoardRow["portal_status"] => {
  if (row.client_status === "inactive") return "inactive";
  if (row.has_active_user) return "active";
  if (row.has_invited_user) return "invited";
  return "none";
};

export const mapBoardRow = (row: any): ClientBoardRow => ({
  id: row.id,
  name: row.name,
  portal_status: portalStatusOf(row),
  account_owner: row.owner_id
    ? {
        team_member_id: row.owner_id,
        name: row.owner_name ?? "",
        avatar_url: row.owner_avatar_url ?? null,
        is_active: row.owner_is_active === true,
      }
    : null,
  primary_contact:
    row.contact_name || row.contact_email
      ? {
          name: row.contact_name || row.contact_email,
          email: row.contact_email ?? null,
          phone: row.contact_phone ?? null,
        }
      : null,
  last_activity: row.activity_at
    ? { at: toIso(row.activity_at), kind: row.activity_kind, title: activityTitle(row.activity_kind, row.activity_title) }
    : null,
  active_projects: Number(row.active_projects) || 0,
  hours_this_month: Number(row.hours_this_month) || 0,
  waiting_on_you: Number(row.waiting_on_you) || 0,
  outstanding: money(row.outstanding),
  overdue_since: row.overdue_since_text ?? null,
  open_quotes: money(row.open_quotes),
  next_date: row.next_on_text ? { date: row.next_on_text, kind: row.next_kind, title: row.next_title ?? "" } : null,
  created_at: toIso(row.created_at),
});

export async function listClientBoard(
  q: Queryable,
  teamId: string,
  userId: string,
  params: ClientBoardQuery,
  /** Only these clients; null for all of them. */
  clientIds: string[] | null = null
): Promise<ClientBoardList> {
  const values: unknown[] = [teamId, userId];
  const ownSql = clientIds ? `AND c.id = ANY($${values.push(clientIds)}::uuid[])` : "";
  let searchSql = "";
  if (params.search) {
    const n = values.push(containsPattern(params.search));
    searchSql = `AND (c.name ILIKE $${n} OR c.company_name ILIKE $${n} OR c.contact_person ILIKE $${n}
      OR c.email ILIKE $${n}
      OR EXISTS (SELECT 1 FROM client_contacts sc
                  WHERE sc.client_id = c.id AND (sc.name ILIKE $${n} OR sc.email ILIKE $${n})))`;
  }

  const sort = BOARD_SORTS[params.sort];
  const direction: Direction = params.reverse ? (sort.direction === "ASC" ? "DESC" : "ASC") : sort.direction;
  // Clients with nothing to sort by stay at the end in both directions.
  const orderBy = `${sort.column} ${direction} NULLS LAST, LOWER(f.name), f.id`;

  const limitParam = values.push(params.limit);
  const offsetParam = values.push((params.page - 1) * params.limit);

  // The counts are joined to the page so they still come back when the page itself is empty.
  const result = await q.query(
    `${boardCtes(`${ownSql} ${searchSql}`)},
     flagged AS (
       SELECT b.*,
              (b.active_projects > 0 OR b.waiting_on_you > 0 OR b.top_outstanding IS NOT NULL) AS is_active,
              (b.waiting_on_you > 0 OR b.overdue_since IS NOT NULL) AS needs_attention
         FROM board b
     ),
     totals AS (
       SELECT COUNT(*) FILTER (WHERE is_active)::int AS count_active,
              COUNT(*) FILTER (WHERE needs_attention)::int AS count_attention,
              COUNT(*)::int AS count_all
         FROM flagged
     ),
     paged AS (
       SELECT ${ROW_COLUMNS("f")}, ROW_NUMBER() OVER (ORDER BY ${orderBy}) AS position
         FROM flagged f
        WHERE ${FILTER_SQL[params.filter]}
        ORDER BY position
        LIMIT $${limitParam} OFFSET $${offsetParam}
     )
     SELECT t.count_active, t.count_attention, t.count_all, p.*
       FROM totals t
       LEFT JOIN paged p ON TRUE
      ORDER BY p.position`,
    values
  );

  const first = result.rows[0] ?? {};
  const counts = {
    active: first.count_active ?? 0,
    attention: first.count_attention ?? 0,
    all: first.count_all ?? 0,
  };

  return {
    items: result.rows.filter(row => row.id).map(mapBoardRow),
    total: counts[params.filter],
    page: params.page,
    limit: params.limit,
    counts,
  };
}

export async function getClientBoardRow(
  q: Queryable,
  teamId: string,
  userId: string,
  organizationId: string
): Promise<ClientBoardRow> {
  const result = await q.query(`${boardCtes("AND c.id = $3")} SELECT ${ROW_COLUMNS("b")} FROM board b`, [
    teamId,
    userId,
    organizationId,
  ]);
  if (result.rows.length === 0) throw notFound("Client");
  return mapBoardRow(result.rows[0]);
}
