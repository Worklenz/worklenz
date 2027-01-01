jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

import db from "../config/db";
import {
  applyInvoicePayment,
  derivePaymentStatusFromAmount,
} from "../services/client-portal-v2/invoice-payment.service";
import { createQueryResult } from "./utils/db-mock";

const mockedQuery = db.query as jest.Mock;
const mockedConnect = db.connect as jest.Mock;

const TEAM_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TEAM_ID = "99999999-9999-4999-8999-999999999999";
const INVOICE_ID = "33333333-3333-4333-8333-333333333333";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";

const makeInvoice = (over: Record<string, unknown> = {}) => ({
  id: INVOICE_ID,
  invoice_no: "INV-047",
  status: "sent",
  payment_status: "unpaid",
  amount: "9300.00",
  paid_amount: "0.00",
  paid_at: null,
  client_id: CLIENT_ID,
  ...over,
});

const mockTx = (answer: (sql: string, params?: unknown[]) => unknown[]) => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      const text = String(sql);
      calls.push({ sql: text, params });
      return createQueryResult(answer(text, params) as any[]);
    }),
    release: jest.fn(),
  };
  mockedConnect.mockResolvedValue(client);
  return { client, calls };
};

const sqlOf = (calls: Array<{ sql: string }>) =>
  calls.map(c => c.sql.replace(/\s+/g, " ").trim());

beforeEach(() => {
  mockedQuery.mockReset();
  mockedConnect.mockReset();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("derivePaymentStatusFromAmount", () => {
  it("derives unpaid, partially_paid and paid with rounding and clamping", () => {
    expect(derivePaymentStatusFromAmount(100, 0)).toEqual({ paymentStatus: "unpaid", paidAmount: 0 });
    expect(derivePaymentStatusFromAmount(100, -25)).toEqual({ paymentStatus: "unpaid", paidAmount: 0 });
    expect(derivePaymentStatusFromAmount(100, Number.NaN)).toEqual({ paymentStatus: "unpaid", paidAmount: 0 });
    expect(derivePaymentStatusFromAmount(100, 33.336)).toEqual({ paymentStatus: "partially_paid", paidAmount: 33.34 });
    expect(derivePaymentStatusFromAmount(100, 100)).toEqual({ paymentStatus: "paid", paidAmount: 100 });
    expect(derivePaymentStatusFromAmount(100, 250)).toEqual({ paymentStatus: "paid", paidAmount: 100 });
    expect(derivePaymentStatusFromAmount(0, 10)).toEqual({ paymentStatus: "unpaid", paidAmount: 0 });
  });
});

describe("applyInvoicePayment", () => {
  it("applies a partial payment, locks the row and does not send a paid notification", async () => {
    const { client, calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [makeInvoice()];
      if (sql.includes("UPDATE client_portal_invoices")) {
        return [makeInvoice({ payment_status: "partially_paid", paid_amount: "4000.00", paid_at: "2026-10-01T10:00:00.000Z" })];
      }
      return [];
    });

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 4000.004,
    });

    expect(result).toEqual({ changed: true });
    const lock = calls.find(c => c.sql.includes("FOR UPDATE"))!;
    expect(lock.sql).toContain("organization_team_id = $2");
    expect(lock.sql).toContain("deleted_at IS NULL");
    expect(lock.params).toEqual([INVOICE_ID, TEAM_ID]);

    const update = calls.find(c => c.sql.includes("UPDATE client_portal_invoices"))!;
    expect(update.params).toEqual([INVOICE_ID, "partially_paid", 4000, null]);
    expect(sqlOf(calls).at(-1)).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("applies a full payment and sends the Invoice Paid notification once", async () => {
    const paidAt = "2026-10-02T12:30:00.000Z";
    mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [makeInvoice({ payment_status: "partially_paid", paid_amount: "4000.00" })];
      if (sql.includes("UPDATE client_portal_invoices")) {
        return [makeInvoice({ payment_status: "paid", paid_amount: "9300.00", paid_at: paidAt })];
      }
      return [];
    });
    mockedQuery.mockResolvedValueOnce(createQueryResult([{ id: "notif-1" }]));

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 9300,
      paidAt,
    });

    expect(result).toEqual({ changed: true });
    expect(mockedQuery).toHaveBeenCalledTimes(1);
    const [notifSql, notifParams] = mockedQuery.mock.calls[0];
    expect(String(notifSql)).toContain("INSERT INTO client_portal_notifications");
    expect(notifParams).toEqual([
      CLIENT_ID,
      TEAM_ID,
      "invoice_paid",
      "Invoice Paid",
      "Invoice INV-047 has been marked as paid",
      INVOICE_ID,
      "INV-047",
      JSON.stringify({ status: "paid", paidAt }),
    ]);
  });

  it("returns changed: false with no write and no second notification when values repeat", async () => {
    const existingPaidAt = "2026-10-02T12:30:00.000Z";
    const { calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) {
        return [makeInvoice({ payment_status: "paid", paid_amount: "9300.00", paid_at: existingPaidAt })];
      }
      return [];
    });

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 9300,
      paidAt: existingPaidAt,
    });

    expect(result).toEqual({ changed: false });
    expect(calls.some(c => c.sql.includes("UPDATE client_portal_invoices"))).toBe(false);
    expect(sqlOf(calls).at(-1)).toBe("COMMIT");
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("returns changed: false when repeating a full payment without paidAt", async () => {
    const { calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) {
        return [makeInvoice({ payment_status: "paid", paid_amount: "9300.00", paid_at: "2026-10-02T12:30:00.000Z" })];
      }
      return [];
    });

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 15000,
    });

    expect(result).toEqual({ changed: false });
    expect(calls.some(c => c.sql.includes("UPDATE client_portal_invoices"))).toBe(false);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("honours a new explicit paidAt on an already paid invoice without sending a second notification", async () => {
    const newPaidAt = new Date("2026-10-05T08:00:00.000Z");
    const { calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) {
        return [makeInvoice({ payment_status: "paid", paid_amount: "9300.00", paid_at: "2026-10-02T12:30:00.000Z" })];
      }
      if (sql.includes("UPDATE client_portal_invoices")) {
        return [makeInvoice({ payment_status: "paid", paid_amount: "9300.00", paid_at: newPaidAt.toISOString() })];
      }
      return [];
    });

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 9300,
      paidAt: newPaidAt,
    });

    expect(result).toEqual({ changed: true });
    const update = calls.find(c => c.sql.includes("UPDATE client_portal_invoices"))!;
    expect(update.sql).toContain("$5::timestamptz");
    expect(update.params).toEqual([INVOICE_ID, "paid", 9300, null, newPaidAt.toISOString()]);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("clamps over-payments to the invoice amount and marks them paid", async () => {
    const { calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [makeInvoice()];
      if (sql.includes("UPDATE client_portal_invoices")) {
        return [makeInvoice({ payment_status: "paid", paid_amount: "9300.00", paid_at: "2026-10-01T00:00:00.000Z" })];
      }
      return [];
    });
    mockedQuery.mockResolvedValueOnce(createQueryResult([{ id: "notif-1" }]));

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 999999,
    });

    expect(result).toEqual({ changed: true });
    const update = calls.find(c => c.sql.includes("UPDATE client_portal_invoices"))!;
    expect(update.params).toEqual([INVOICE_ID, "paid", 9300, null]);
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });

  it("clamps zero and negative payments to 0 as unpaid and clears paid_at", async () => {
    const { calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) {
        return [makeInvoice({ payment_status: "partially_paid", paid_amount: "4000.00", paid_at: "2026-10-01T00:00:00.000Z" })];
      }
      if (sql.includes("UPDATE client_portal_invoices")) {
        return [makeInvoice({ payment_status: "unpaid", paid_amount: "0.00", paid_at: null })];
      }
      return [];
    });

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: -50,
      paidAt: "2026-10-02T00:00:00.000Z",
    });

    expect(result).toEqual({ changed: true });
    const update = calls.find(c => c.sql.includes("UPDATE client_portal_invoices"))!;
    expect(update.sql).toContain("WHEN $2 = 'unpaid' THEN NULL");
    expect(update.params).toEqual([INVOICE_ID, "unpaid", 0, null]);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("returns changed: false when zero payment is applied to an already unpaid invoice", async () => {
    const { calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [makeInvoice()];
      return [];
    });

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 0,
    });

    expect(result).toEqual({ changed: false });
    expect(calls.some(c => c.sql.includes("UPDATE client_portal_invoices"))).toBe(false);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("throws and rolls back for a missing invoice or wrong team", async () => {
    const { client, calls } = mockTx(() => []);

    await expect(
      applyInvoicePayment({
        teamId: OTHER_TEAM_ID,
        invoiceId: INVOICE_ID,
        paidAmount: 500,
      })
    ).rejects.toThrow("Invoice not found");

    const lock = calls.find(c => c.sql.includes("FOR UPDATE"))!;
    expect(lock.params).toEqual([INVOICE_ID, OTHER_TEAM_ID]);
    expect(sqlOf(calls).at(-1)).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("throws and rolls back for a cancelled invoice", async () => {
    const { client, calls } = mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [makeInvoice({ status: "cancelled" })];
      return [];
    });

    await expect(
      applyInvoicePayment({
        teamId: TEAM_ID,
        invoiceId: INVOICE_ID,
        paidAmount: 9300,
      })
    ).rejects.toThrow(/cancelled/i);

    expect(calls.some(c => c.sql.includes("UPDATE client_portal_invoices"))).toBe(false);
    expect(sqlOf(calls).at(-1)).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it("throws on an invalid paidAt without opening a connection", async () => {
    await expect(
      applyInvoicePayment({
        teamId: TEAM_ID,
        invoiceId: INVOICE_ID,
        paidAmount: 100,
        paidAt: "not-a-date",
      })
    ).rejects.toThrow(/paidAt/i);

    expect(mockedConnect).not.toHaveBeenCalled();
  });

  it("does not fail after commit when notification creation fails", async () => {
    mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [makeInvoice()];
      if (sql.includes("UPDATE client_portal_invoices")) {
        return [makeInvoice({ payment_status: "paid", paid_amount: "9300.00", paid_at: "2026-10-02T00:00:00.000Z" })];
      }
      return [];
    });
    mockedQuery.mockRejectedValueOnce(new Error("notifications down"));

    await expect(
      applyInvoicePayment({
        teamId: TEAM_ID,
        invoiceId: INVOICE_ID,
        paidAmount: 9300,
      })
    ).resolves.toEqual({ changed: true });
  });
});
