import type { InboxItem } from '@/types/client-portal/v2';
import { PORTAL_ROOT, portalPaths } from '../../portal-paths';

export const HUB_NS = 'client-portal-v2-hub';

export const formatCurrencyAmount = (currency: string, amount: number, locale?: string): string => {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
  } catch {
    // An unknown currency code should still show the number.
    return `${currency} ${amount.toFixed(2)}`;
  }
};

export const inboxPath = (clientId: string): string =>
  `${PORTAL_ROOT}/inbox?client_id=${encodeURIComponent(clientId)}`;

export const newQuotePath = (clientId: string): string =>
  `${PORTAL_ROOT}/quotes/create?clientId=${encodeURIComponent(clientId)}`;

export const newInvoicePath = (clientId: string): string =>
  `${PORTAL_ROOT}/invoices/create?clientId=${encodeURIComponent(clientId)}`;

export const quotePath = (quoteId: string): string => `${PORTAL_ROOT}/quotes/${quoteId}`;

/** The project in the main app, as opposed to its portal settings page. */
export const projectAppPath = (projectId: string): string => `/worklenz/projects/${projectId}`;

/** A quote opens on its own page, or in the Inbox for an account owner, who cannot open that page. */
export const inboxItemPath = (
  item: Pick<InboxItem, 'id' | 'type' | 'client_id'>,
  canOpenQuotes = true
): string => {
  switch (item.type) {
    case 'approval':
      return portalPaths.approval(item.id);
    case 'change_request':
      return portalPaths.changeRequest(item.id);
    case 'quote':
      return canOpenQuotes
        ? quotePath(item.id)
        : `${inboxPath(item.client_id)}&item=quote:${encodeURIComponent(item.id)}`;
    case 'message':
      return portalPaths.discussion(item.id);
  }
};
