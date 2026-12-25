/**
 * Clients board and client hub header (Clients redesign, phase 1).
 * Served by GET /clients/portal/v2/board and /board/:id.
 */
export type ClientBoardFilter = 'active' | 'attention' | 'all';

/** `open_tickets` and `retainer_used` join this list when tickets and retainers exist. */
export type ClientBoardSort =
  | 'recent_activity'
  | 'waiting_on_you'
  | 'outstanding'
  | 'overdue'
  | 'hours'
  | 'next_date'
  | 'client_since'
  | 'name';

export interface ClientAccountOwner {
  team_member_id: string;
  name: string;
  avatar_url: string | null;
  /** False once the member is deactivated; they stay the owner until someone changes it. */
  is_active: boolean;
}

export interface MoneyByCurrency {
  currency: string;
  amount: number;
}

export type ClientActivityKind =
  | 'task'
  | 'comment'
  | 'file'
  | 'time_log'
  | 'message'
  | 'quote'
  | 'invoice'
  | 'approval'
  | 'change_request';

export interface ClientBoardRow {
  id: string;
  name: string;
  /** `none`: nobody invited. `invited`: nobody has signed in yet. `active`: someone has. `inactive`: client deactivated. */
  portal_status: 'none' | 'invited' | 'active' | 'inactive';
  account_owner: ClientAccountOwner | null;
  primary_contact: { name: string; email: string | null; phone: string | null } | null;
  last_activity: { at: string; kind: ClientActivityKind; title: string } | null;
  active_projects: number;
  hours_this_month: number;
  /** Items the team must act on: change requests to review or turn into work, approvals sent back, unread client messages. */
  waiting_on_you: number;
  /** Unpaid, sent invoices. Never summed across currencies. */
  outstanding: MoneyByCurrency[];
  /** Due date of the oldest overdue unpaid invoice (YYYY-MM-DD), or null. */
  overdue_since: string | null;
  open_quotes: MoneyByCurrency[];
  next_date: { date: string; kind: 'milestone' | 'invoice_due' | 'approval_due' | 'project_end'; title: string } | null;
  created_at: string;
}

export interface ClientBoardList {
  items: ClientBoardRow[];
  total: number;
  page: number;
  limit: number;
  /** Whole-workspace counts for the filter tabs (they respect `search`, not `filter`). */
  counts: Record<ClientBoardFilter, number>;
}

export interface ClientBoardParams {
  /** Default `active`: has an active project or something waiting. */
  filter?: ClientBoardFilter;
  /** Default `recent_activity`. */
  sort?: ClientBoardSort;
  /** Reverses the sort's natural direction. */
  reverse?: boolean;
  search?: string;
  page?: number;
  limit?: number;
}

export interface SetAccountOwnerRequest {
  organizationId: string;
  team_member_id: string | null;
}
