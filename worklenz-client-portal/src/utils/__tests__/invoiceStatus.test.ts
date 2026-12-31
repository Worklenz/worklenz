import { describe, expect, it } from 'vitest';
import { getInvoiceDisplayStatus, getPartialPaymentSummary } from '../invoiceStatus';

describe('getPartialPaymentSummary', () => {
  it('returns paid and remaining for an active partially_paid invoice', () => {
    expect(
      getPartialPaymentSummary({
        status: 'sent',
        paymentStatus: 'partially_paid',
        amount: 500,
        paidAmount: 150,
      })
    ).toEqual({ paid: 150, remaining: 350 });
  });

  it('returns no remaining amount for a cancelled partially_paid invoice while keeping paidAmount when positive', () => {
    expect(
      getPartialPaymentSummary({
        status: 'cancelled',
        paymentStatus: 'partially_paid',
        amount: 500,
        paidAmount: 150,
      })
    ).toEqual({ paid: 150, remaining: null });
  });

  it('returns null for a cancelled partially_paid invoice when paidAmount is 0', () => {
    expect(
      getPartialPaymentSummary({
        status: 'cancelled',
        paymentStatus: 'partially_paid',
        amount: 500,
        paidAmount: 0,
      })
    ).toBeNull();
  });

  it('keeps Cancelled display status even when paymentStatus is partially_paid', () => {
    expect(getInvoiceDisplayStatus({ status: 'cancelled', paymentStatus: 'partially_paid' })).toBe('cancelled');
  });
});
