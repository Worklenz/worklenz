import { clearPaymentDraft } from './paymentDraft';

/** A decision comment kept while the person signs in again with an email code. */
interface ApprovalDraft {
  userId: string;
  approvalId: string;
  revision: number;
  comment: string;
}

const KEY = 'clientPortalApprovalDraft';

export const saveApprovalDraft = (draft: ApprovalDraft): void => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // sessionStorage unavailable: the comment cannot be kept
  }
};

export const clearApprovalDraft = (): void => {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
};

/** The kept comment, only for the same person, approval and revision. */
export const readApprovalDraft = (context: Omit<ApprovalDraft, 'comment'>): string => {
  try {
    const draft = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<ApprovalDraft> | null;
    return draft?.userId === context.userId &&
      draft.approvalId === context.approvalId &&
      draft.revision === context.revision &&
      typeof draft.comment === 'string'
      ? draft.comment
      : '';
  } catch {
    return '';
  }
};

/** Everything kept for the way back from an email-code sign-in. */
export const clearStepUpDrafts = (): void => {
  clearPaymentDraft();
  clearApprovalDraft();
};
