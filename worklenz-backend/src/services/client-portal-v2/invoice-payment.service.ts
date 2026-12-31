import db from "../../config/db";
import {
  PaymentStatus,
  resolvePayment,
  roundMoney,
} from "../../controllers/client-portal/client-portal-invoice-helpers";
import type { Queryable } from "./types";

export interface ApplyInvoicePaymentInput {
  teamId: string;
  invoiceId: string;
  paidAmount: number;
  paidAt?: Date | string | null;
}

export interface InvoicePaymentRow {
  id: string;
  invoice_no: string;
  amount: string;
  currency: string;
  status: string;
  payment_status: string;
  paid_amount: string;
  paid_at: string | Date | null;
  updated_at: string | Date;
  payment_proof_url: string | null;
}

export interface WriteInvoicePaymentParams {
  invoiceId: string;
  paymentStatus: PaymentStatus;
  paidAmount: number;
  proofUrl?: string | null;
  paidAt?: string | null;
}

export interface InvoicePaidNotificationParams {
  clientId: string | null | undefined;
  teamId: string;
  invoiceId: string;
  invoiceNo: string;
  previousPaymentStatus: string;
  paymentStatus: PaymentStatus;
  paidAt: string | Date | null;
}

export type InvoiceNotifier = (
  clientId: string,
  organizationId: string,
  type: string,
  title: string,
  message: string,
  referenceId?: string,
  referenceNumber?: string,
  metadata?: Record<string, unknown>
) => Promise<string | null>;

/**
 * Derives payment_status and clamped/rounded paid_amount solely from a paid amount
 * and the invoice total, reusing resolvePayment so rounding and clamping match recordPayment.
 */
export function derivePaymentStatusFromAmount(
  invoiceAmount: number,
  enteredAmount: unknown
): { paymentStatus: PaymentStatus; paidAmount: number } {
  const resolved = resolvePayment("partially_paid", invoiceAmount, enteredAmount);
  if (resolved.paidAmount <= 0) {
    return { paymentStatus: "unpaid", paidAmount: 0 };
  }
  return resolved;
}

function parsePaidAt(paidAt: Date | string | null | undefined): Date | null {
  if (paidAt === undefined || paidAt === null) return null;
  const parsed = paidAt instanceof Date ? paidAt : new Date(paidAt);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid paidAt timestamp");
  }
  return parsed;
}

/**
 * Writes the invoice payment fields and, when a proof URL is provided, marks any replaced
 * attachment as a private payment_proof. When paidAt is omitted, paid_at uses NOW() (4 params),
 * matching the existing recordPayment SQL shape.
 */
export async function writeInvoicePayment(
  queryable: Queryable,
  params: WriteInvoicePaymentParams
): Promise<InvoicePaymentRow> {
  const hasPaidAt = params.paidAt !== undefined && params.paidAt !== null;
  const paidAtExpr = hasPaidAt ? "$5::timestamptz" : "NOW()";

  const sql = `
    WITH replaced_proof AS (
      -- Older proofs were saved without the mark that keeps them private once nothing points at them.
      UPDATE client_portal_attachments a
         SET purpose = 'payment_proof', updated_at = NOW()
        FROM client_portal_invoices i
       WHERE $4::text IS NOT NULL AND i.id = $1
         AND a.file_url = i.payment_proof_url AND a.client_id = i.client_id
         AND a.organization_team_id = i.organization_team_id
         AND a.purpose IS DISTINCT FROM 'payment_proof'
    )
    UPDATE client_portal_invoices
    SET payment_status = $2,
        paid_amount = $3,
        paid_at = CASE WHEN $2 = 'unpaid' THEN NULL ELSE ${paidAtExpr} END,
        payment_proof_url = COALESCE($4, payment_proof_url),
        updated_at = NOW()
    WHERE id = $1
    RETURNING id, invoice_no, amount, currency, status, payment_status, paid_amount,
              paid_at, updated_at, payment_proof_url
  `;

  const queryParams = hasPaidAt
    ? [params.invoiceId, params.paymentStatus, params.paidAmount, params.proofUrl ?? null, params.paidAt]
    : [params.invoiceId, params.paymentStatus, params.paidAmount, params.proofUrl ?? null];

  const updateResult = await queryable.query(sql, queryParams);
  return updateResult.rows[0] as InvoicePaymentRow;
}

/** Default client_portal_notifications writer matching ClientPortalControllerBase.createNotification. */
export async function insertInvoiceNotification(
  queryable: Queryable,
  clientId: string,
  organizationId: string,
  type: string,
  title: string,
  message: string,
  referenceId?: string,
  referenceNumber?: string,
  metadata?: Record<string, unknown>
): Promise<string | null> {
  const result = await queryable.query(
    `
      INSERT INTO client_portal_notifications
        (client_id, organization_team_id, type, title, message, reference_id, reference_number, metadata)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING id
    `,
    [
      clientId,
      organizationId,
      type,
      title,
      message,
      referenceId || null,
      referenceNumber || null,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );
  return result.rows[0]?.id || null;
}

/**
 * Sends the client's "Invoice Paid" notification only when the invoice has just transitioned
 * into payment_status = 'paid'. Failures are logged and never fail the caller's payment write.
 */
export async function notifyInvoicePaidIfNewlyPaid(
  params: InvoicePaidNotificationParams,
  notifier?: InvoiceNotifier
): Promise<void> {
  if (
    !params.clientId ||
    params.paymentStatus !== "paid" ||
    params.previousPaymentStatus === "paid"
  ) {
    return;
  }

  const send: InvoiceNotifier =
    notifier ?? ((...args) => insertInvoiceNotification(db, ...args));

  try {
    await send(
      params.clientId,
      params.teamId,
      "invoice_paid",
      "Invoice Paid",
      `Invoice ${params.invoiceNo} has been marked as paid`,
      params.invoiceId,
      params.invoiceNo,
      { status: "paid", paidAt: params.paidAt }
    );
  } catch (error) {
    console.error("Error creating invoice paid notification:", error);
  }
}

/**
 * Shared write + notification entrypoint for external integrations (e.g. accounting sync).
 * Runs inside its own transaction, locks the invoice row with FOR UPDATE, derives payment_status
 * from paidAmount using the same rounding/clamping rules as recordPayment, skips writes and
 * notifications when values are unchanged, and notifies the client once when transitioning to paid.
 */
export async function applyInvoicePayment(
  input: ApplyInvoicePaymentInput
): Promise<{ changed: boolean }> {
  const { teamId, invoiceId, paidAmount, paidAt } = input;

  if (!teamId || !invoiceId) {
    throw new Error("teamId and invoiceId are required");
  }

  const normalizedPaidAt = parsePaidAt(paidAt);

  const client = await db.connect();
  let committed = false;
  let notification: InvoicePaidNotificationParams | null = null;

  try {
    await client.query("BEGIN");

    const lockedResult = await client.query(
      `SELECT id, invoice_no, status, payment_status, amount, paid_amount, paid_at, client_id
       FROM client_portal_invoices
       WHERE id = $1 AND organization_team_id = $2 AND deleted_at IS NULL
       FOR UPDATE`,
      [invoiceId, teamId]
    );

    const invoice = lockedResult.rows[0];
    if (!invoice) {
      throw new Error("Invoice not found");
    }

    if (invoice.status === "cancelled") {
      throw new Error("Cannot apply payment to a cancelled invoice");
    }

    const resolved = derivePaymentStatusFromAmount(
      parseFloat(invoice.amount),
      paidAmount
    );
    const currentPaidAmount = roundMoney(parseFloat(invoice.paid_amount || "0"));
    const samePayment =
      invoice.payment_status === resolved.paymentStatus &&
      currentPaidAmount === resolved.paidAmount;

    if (samePayment) {
      const currentPaidAtMs =
        invoice.paid_at === null || invoice.paid_at === undefined
          ? null
          : new Date(invoice.paid_at).getTime();
      const paidAtUnchanged =
        resolved.paymentStatus === "unpaid" ||
        normalizedPaidAt === null ||
        currentPaidAtMs === normalizedPaidAt.getTime();

      if (paidAtUnchanged) {
        await client.query("COMMIT");
        committed = true;
        return { changed: false };
      }
    }

    const updated = await writeInvoicePayment(client, {
      invoiceId,
      paymentStatus: resolved.paymentStatus,
      paidAmount: resolved.paidAmount,
      proofUrl: null,
      paidAt:
        resolved.paymentStatus === "unpaid"
          ? null
          : normalizedPaidAt?.toISOString() ?? null,
    });

    await client.query("COMMIT");
    committed = true;

    notification = {
      clientId: invoice.client_id,
      teamId,
      invoiceId,
      invoiceNo: invoice.invoice_no,
      previousPaymentStatus: invoice.payment_status,
      paymentStatus: resolved.paymentStatus,
      paidAt: updated.paid_at,
    };
  } catch (error) {
    if (!committed) {
      await client.query("ROLLBACK");
    }
    throw error;
  } finally {
    client.release();
  }

  if (notification) {
    await notifyInvoicePaidIfNewlyPaid(notification);
  }

  return { changed: true };
}
