import type { LastNudge } from './share';

/**
 * Unified inbox (Clients redesign, phase 1). Served by GET /clients/portal/v2/inbox.
 * It lists open items only; finished ones live on their own pages.
 */
export type InboxItemType = 'approval' | 'change_request' | 'message' | 'quote';

/** Who has to act next. */
export type InboxSide = 'you' | 'client';

export type InboxReason =
  // waiting on you
  | 'needs_estimate'
  | 'needs_review'
  | 'changes_requested'
  | 'ready_to_convert'
  | 'unread_message'
  | 'needs_reply'
  // waiting on the client
  | 'awaiting_decision'
  | 'awaiting_estimate_approval'
  | 'awaiting_information'
  | 'awaiting_reply'
  | 'quote_sent';

export interface InboxItem {
  /** Id of the approval, change request, thread or quote. */
  id: string;
  type: InboxItemType;
  side: InboxSide;
  reason: InboxReason;
  title: string;
  /** Short plain-text preview (e.g. the latest message), or null. */
  excerpt: string | null;
  /** Human reference such as CR-0008 or Q-0015, or null. */
  ref: string | null;
  client_id: string;
  client_name: string;
  project_id: string | null;
  project_name: string | null;
  updated_at: string;
  /** The newest message of a conversation, sent back when marking it as done. */
  last_message_id?: string | null;
  last_nudge?: LastNudge | null;
}

export interface InboxList {
  /** `you` items first, then `client`; newest first within each. */
  items: InboxItem[];
  /** Counts respect `client_id`, not `type`. */
  counts: Record<'all' | InboxItemType, number>;
}

export interface InboxParams {
  type?: InboxItemType;
  client_id?: string;
}
