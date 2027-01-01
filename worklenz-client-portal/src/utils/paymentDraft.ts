export interface PaymentDraft {
  invoiceId: string;
  userId: string;
  notes: string;
  hadFile: boolean;
}

const KEY = 'clientPortalPaymentDraft';

export const savePaymentDraft = (draft: PaymentDraft): void => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // sessionStorage unavailable: draft cannot be preserved across step-up
  }
};

export const clearPaymentDraft = (): void => {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
};

/**
 * Reads and deletes a saved payment draft only when it matches the same invoice and user.
 * A draft belonging to a different user is deleted immediately and never returned.
 */
export const consumePaymentDraft = (
  invoiceId: string,
  userId: string
): { notes: string; hadFile: boolean } | null => {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      sessionStorage.removeItem(KEY);
      return null;
    }
    const draft = parsed as Partial<PaymentDraft>;
    if (
      typeof draft.invoiceId !== 'string' ||
      typeof draft.userId !== 'string' ||
      typeof draft.notes !== 'string'
    ) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    if (draft.userId !== userId) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    if (draft.invoiceId !== invoiceId) {
      return null;
    }
    sessionStorage.removeItem(KEY);
    return { notes: draft.notes, hadFile: Boolean(draft.hadFile) };
  } catch {
    clearPaymentDraft();
    return null;
  }
};
