import { ServerResponse } from "../models/server-response";

/**
 * Extension point allowing an accounting add-on to lock manual payment recording
 * while an invoice has a synced copy on an active accounting connection.
 *
 * When no provider is registered (add-on absent), every invoice is unlocked and
 * core behaviour is unchanged. When a provider is registered and its lookup fails,
 * the write is refused with a retryable error rather than bypassed.
 */

export interface InvoicePaymentLockInfo {
  locked: true;
  connectorId: string;
  connectorName: string;
  externalUrl: string | null;
  reason: string;
}

export interface IInvoicePaymentLockProvider {
  getLock(teamId: string, invoiceId: string): Promise<InvoicePaymentLockInfo | null>;
}

export class InvoicePaymentLockedError extends Error {
  public readonly status = 409;
  public readonly code = "INVOICE_SYNCED_PAYMENT_LOCKED";
  public readonly lock: InvoicePaymentLockInfo;

  constructor(lock: InvoicePaymentLockInfo) {
    super(lock.reason);
    this.name = "InvoicePaymentLockedError";
    this.lock = lock;
  }
}

export class InvoicePaymentLockUnavailableError extends Error {
  public readonly status = 503;
  public readonly code = "INVOICE_LOCK_CHECK_FAILED";

  constructor(
    message = "Could not check if this invoice is synced with your accounting tool. Please try again."
  ) {
    super(message);
    this.name = "InvoicePaymentLockUnavailableError";
  }
}

let activeProvider: IInvoicePaymentLockProvider | null = null;

/**
 * Registers (or clears when passed null) the accounting invoice payment lock provider.
 */
export function registerInvoicePaymentLockProvider(
  provider: IInvoicePaymentLockProvider | null
): void {
  activeProvider = provider;
}

export function hasInvoicePaymentLockProvider(): boolean {
  return activeProvider !== null;
}

export async function getInvoicePaymentLock(
  teamId: string,
  invoiceId: string
): Promise<InvoicePaymentLockInfo | null> {
  if (!activeProvider) {
    return null;
  }
  try {
    return await activeProvider.getLock(teamId, invoiceId);
  } catch (error) {
    console.error("Failed to check invoice payment lock:", error);
    throw new InvoicePaymentLockUnavailableError();
  }
}

export async function assertInvoicePaymentUnlocked(
  teamId: string,
  invoiceId: string
): Promise<void> {
  const lock = await getInvoicePaymentLock(teamId, invoiceId);
  if (lock) {
    throw new InvoicePaymentLockedError(lock);
  }
}

/** The HTTP answer for a lock error, or null when the error is something else. */
export function invoicePaymentLockResponse(
  error: unknown
): { status: number; body: ServerResponse<unknown> } | null {
  if (error instanceof InvoicePaymentLockedError) {
    const { connectorId, connectorName, externalUrl } = error.lock;
    return {
      status: error.status,
      body: new ServerResponse(false, { code: error.code, connectorId, connectorName, externalUrl }, error.message),
    };
  }
  if (error instanceof InvoicePaymentLockUnavailableError) {
    return { status: error.status, body: new ServerResponse(false, { code: error.code }, error.message) };
  }
  return null;
}
