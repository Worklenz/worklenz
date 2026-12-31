import type { TFunction } from 'i18next';

export interface InvoiceStatusShape {
  status?: string;
  paymentStatus?: string;
  amount?: number;
  paidAmount?: number;
  currency?: string;
}

/**
 * Resolves the status badge to display for an invoice.
 * Payment progress lives in `paymentStatus`, while lifecycle states (`draft`, `cancelled`, `overdue`)
 * stay intact unless the invoice has been fully paid.
 */
export const getInvoiceDisplayStatus = (invoice: Pick<InvoiceStatusShape, 'status' | 'paymentStatus'>): string => {
  const docStatus = invoice.status?.toLowerCase() ?? '';
  const payStatus = invoice.paymentStatus?.toLowerCase() ?? '';

  if (docStatus === 'draft' || docStatus === 'cancelled') return docStatus;
  if (payStatus === 'paid' || docStatus === 'paid') return 'paid';
  if (docStatus === 'overdue') return 'overdue';
  if (payStatus === 'partially_paid') return 'partially_paid';
  return invoice.status ?? '';
};

export const getInvoiceStatusColor = (displayStatus: string): string => {
  switch (displayStatus.toLowerCase()) {
    case 'paid':
      return 'success';
    case 'partially_paid':
    case 'pending':
      return 'warning';
    case 'overdue':
      return 'error';
    case 'cancelled':
      return 'default';
    default:
      return 'default';
  }
};

export const getInvoiceStatusText = (displayStatus: string, t: TFunction): string => {
  switch (displayStatus.toLowerCase()) {
    case 'paid':
      return t('invoices.paid', { defaultValue: 'Paid' });
    case 'partially_paid':
      return t('invoices.partiallyPaid', { defaultValue: 'Partially Paid' });
    case 'pending':
      return t('invoices.pending', { defaultValue: 'Pending' });
    case 'overdue':
      return t('invoices.overdue', { defaultValue: 'Overdue' });
    case 'cancelled':
      return t('invoices.cancelled', { defaultValue: 'Cancelled' });
    default:
      return displayStatus;
  }
};

export const canSubmitInvoicePaymentProof = (
  invoice: Pick<InvoiceStatusShape, 'status' | 'paymentStatus'>
): boolean =>
  invoice.status?.toLowerCase() === 'sent' &&
  invoice.paymentStatus?.toLowerCase() !== 'paid';

export interface PartialPaymentSummary {
  paid: number;
  remaining: number | null;
}

export const getPartialPaymentSummary = (
  invoice: Pick<InvoiceStatusShape, 'status' | 'amount' | 'paymentStatus' | 'paidAmount'>
): PartialPaymentSummary | null => {
  if (invoice.paymentStatus?.toLowerCase() !== 'partially_paid') return null;
  if (typeof invoice.paidAmount !== 'number' || !Number.isFinite(invoice.paidAmount)) return null;
  const total = typeof invoice.amount === 'number' && Number.isFinite(invoice.amount) ? Math.max(0, invoice.amount) : 0;
  const paid = Math.min(Math.max(0, invoice.paidAmount), total);
  if (invoice.status?.toLowerCase() === 'cancelled') {
    return paid > 0 ? { paid, remaining: null } : null;
  }
  const remaining = Math.round((Math.max(0, total - paid) + Number.EPSILON) * 100) / 100;
  return { paid, remaining };
};

export const formatInvoiceCurrency = (amount: number, currency?: string): string => {
  const code = currency || 'USD';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(2)}`;
  }
};
