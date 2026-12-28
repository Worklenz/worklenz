import type { InboxItemType } from '@/types/client-portal/v2/inbox';

export const INBOX_TYPES: InboxItemType[] = ['approval', 'change_request', 'message', 'quote'];

export interface InboxSelection {
  type: InboxItemType;
  id: string;
}

export const parseInboxType = (value: string | null): InboxItemType | undefined =>
  INBOX_TYPES.find(type => type === value);

/** Reads `?item=type:id`; anything else is no selection. */
export const parseInboxSelection = (value: string | null): InboxSelection | null => {
  if (!value) return null;
  const separator = value.indexOf(':');
  const type = parseInboxType(value.slice(0, separator));
  const id = value.slice(separator + 1);
  return separator > 0 && type && id ? { type, id } : null;
};

export const toInboxItemParam = ({ type, id }: InboxSelection): string => `${type}:${id}`;
