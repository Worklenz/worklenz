import type { InboxItemType, InboxReason, InboxSide } from '@/types/client-portal/v2/inbox';

interface Copy {
  key: string;
  defaultValue: string;
}

/** The type filter pills (plural). */
export const FILTER_COPY: Record<'all' | InboxItemType, Copy> = {
  all: { key: 'filter.all', defaultValue: 'All' },
  approval: { key: 'filter.approval', defaultValue: 'Approvals' },
  change_request: { key: 'filter.change_request', defaultValue: 'Change requests' },
  message: { key: 'filter.message', defaultValue: 'Messages' },
  quote: { key: 'filter.quote', defaultValue: 'Quotes' },
};

/** What one row is (singular). */
export const TYPE_COPY: Record<InboxItemType, Copy> = {
  approval: { key: 'type.approval', defaultValue: 'Approval' },
  change_request: { key: 'type.change_request', defaultValue: 'Change request' },
  message: { key: 'type.message', defaultValue: 'Message' },
  quote: { key: 'type.quote', defaultValue: 'Quote' },
};

export const SIDE_COPY: Record<InboxSide, Copy> = {
  you: { key: 'side.you', defaultValue: 'Waiting on you' },
  client: { key: 'side.client', defaultValue: 'Waiting on client' },
};

export const REASON_COPY: Record<InboxReason, Copy> = {
  needs_estimate: { key: 'reason.needs_estimate', defaultValue: 'Needs your estimate' },
  needs_review: { key: 'reason.needs_review', defaultValue: 'Needs your review' },
  changes_requested: { key: 'reason.changes_requested', defaultValue: 'Client requested changes' },
  ready_to_convert: {
    key: 'reason.ready_to_convert',
    defaultValue: 'Approved, ready to turn into tasks',
  },
  unread_message: { key: 'reason.unread_message', defaultValue: 'Unread message' },
  needs_reply: { key: 'reason.needs_reply', defaultValue: 'Needs your reply' },
  awaiting_decision: { key: 'reason.awaiting_decision', defaultValue: 'Waiting for a decision' },
  awaiting_estimate_approval: {
    key: 'reason.awaiting_estimate_approval',
    defaultValue: 'Waiting for estimate approval',
  },
  awaiting_information: {
    key: 'reason.awaiting_information',
    defaultValue: 'Waiting for more information',
  },
  awaiting_reply: { key: 'reason.awaiting_reply', defaultValue: 'Waiting for a reply' },
  quote_sent: { key: 'reason.quote_sent', defaultValue: 'Quote sent' },
};
