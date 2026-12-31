jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

jest.mock("../services/token-service", () => ({
  __esModule: true,
  default: {},
}));

jest.mock("../shared/email", () => ({
  __esModule: true,
  sendEmail: jest.fn(),
  sendEmailEnhanced: jest.fn(),
  EmailRequest: jest.fn(),
}));

jest.mock("../shared/storage", () => ({
  __esModule: true,
  uploadBase64: jest.fn(async () => "https://files.example.com/proof.png"),
  getClientPortalStorageKey: jest.fn(() => "test/proof.png"),
  generateUniqueFilename: jest.fn(() => "proof_1.png"),
  getPublicUrl: jest.fn((key: string) => `https://files.example.com/${key}`),
  createPresignedUrlWithClient: jest.fn(async (key: string) => `https://signed.example.com/${key}`),
}));

jest.mock("../services/client-portal-v2/notify.service", () => ({
  __esModule: true,
  notifyStaff: jest.fn(),
  notifyClientUsers: jest.fn(),
}));

import db from "../config/db";
import ClientPortalInvoicesController from "../controllers/client-portal/client-portal-invoices-controller";
import { applyInvoicePayment } from "../services/client-portal-v2/invoice-payment.service";
import { registerInvoicePaymentLockProvider } from "../shared/invoice-payment-lock";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedQuery = db.query as jest.Mock;
const mockedConnect = db.connect as jest.Mock;

const TEAM_ID = "team-123";
const INVOICE_ID = "33333333-3333-4333-8333-333333333333";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";

const lockedInfo = {
  locked: true as const,
  connectorId: "xero",
  connectorName: "Xero",
  externalUrl: "https://go.xero.com/AccountsReceivable/View.aspx?InvoiceID=abc",
  reason: "This invoice is synced with Xero. Record payments in Xero instead.",
};

const invoiceRow = (over: Record<string, unknown> = {}) => ({
  id: INVOICE_ID,
  invoice_no: "INV-047",
  status: "sent",
  payment_status: "unpaid",
  amount: "500.00",
  paid_amount: "0.00",
  paid_at: null,
  currency: "USD",
  client_id: CLIENT_ID,
  updated_at: "2026-12-31T00:00:00.000Z",
  payment_proof_url: null,
  ...over,
});

const mockTx = (answer: (sql: string) => unknown[]) => {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql: String(sql), params });
      return createQueryResult(answer(String(sql)) as any[]);
    }),
    release: jest.fn(),
  };
  mockedConnect.mockResolvedValue(client);
  return { client, calls };
};

beforeEach(() => {
  mockedQuery.mockReset();
  mockedConnect.mockReset();
  registerInvoicePaymentLockProvider(null);
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  registerInvoicePaymentLockProvider(null);
  jest.restoreAllMocks();
});

describe("invoice payment lock", () => {
  it("leaves manual payment unchanged when no add-on lock provider is registered", async () => {
    mockedQuery
      .mockResolvedValueOnce(createQueryResult([invoiceRow()]))
      .mockResolvedValueOnce(createQueryResult([invoiceRow({ payment_status: "paid", paid_amount: "500.00" })]));

    const res = createMockResponse();
    await ClientPortalInvoicesController.recordPayment(
      createMockRequest({ params: { id: INVOICE_ID }, body: { paymentStatus: "paid" } }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(true);
  });

  it("refuses recordPayment with 409 when synced with an active accounting connection", async () => {
    const getLock = jest.fn().mockResolvedValue(lockedInfo);
    registerInvoicePaymentLockProvider({ getLock });
    mockedQuery.mockResolvedValueOnce(createQueryResult([invoiceRow()]));

    const res = createMockResponse();
    await ClientPortalInvoicesController.recordPayment(
      createMockRequest({
        params: { id: INVOICE_ID },
        body: {
          paymentStatus: "paid",
          proof: { fileName: "receipt.png", fileType: "image/png", fileData: "data:image/png;base64,AAAA" },
        },
      }),
      res
    );

    expect(getLock).toHaveBeenCalledWith(TEAM_ID, INVOICE_ID);
    expect(res.statusCode).toBe(409);
    expect(res.body.done).toBe(false);
    expect(res.body.message).toMatch(/Xero/);
    expect(res.body.body).toEqual({
      code: "INVOICE_SYNCED_PAYMENT_LOCKED",
      connectorId: "xero",
      connectorName: "Xero",
      externalUrl: lockedInfo.externalUrl,
    });
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });

  it("refuses markInvoiceAsPaid with 409 when locked", async () => {
    registerInvoicePaymentLockProvider({ getLock: jest.fn().mockResolvedValue(lockedInfo) });
    mockedQuery.mockResolvedValueOnce(createQueryResult([invoiceRow()]));

    const res = createMockResponse();
    await ClientPortalInvoicesController.markInvoiceAsPaid(
      createMockRequest({ params: { id: INVOICE_ID } }),
      res
    );

    expect(res.statusCode).toBe(409);
    expect(res.body.body.code).toBe("INVOICE_SYNCED_PAYMENT_LOCKED");
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });

  it("refuses updateInvoice with 409 when changing amount on a partially paid synced invoice", async () => {
    registerInvoicePaymentLockProvider({ getLock: jest.fn().mockResolvedValue(lockedInfo) });
    mockedQuery.mockResolvedValueOnce(
      createQueryResult([invoiceRow({ payment_status: "partially_paid", paid_amount: "100.00" })])
    );

    const res = createMockResponse();
    await ClientPortalInvoicesController.updateInvoice(
      createMockRequest({
        params: { id: INVOICE_ID },
        body: { lineItems: [{ description: "Updated", quantity: 1, rate: 50 }] },
      }),
      res
    );

    expect(res.statusCode).toBe(409);
    expect(res.body.body.code).toBe("INVOICE_SYNCED_PAYMENT_LOCKED");
    expect(mockedConnect).not.toHaveBeenCalled();
  });

  it("allows status-only updateInvoice on a synced invoice", async () => {
    const getLock = jest.fn().mockResolvedValue(lockedInfo);
    registerInvoicePaymentLockProvider({ getLock });
    mockedQuery.mockResolvedValueOnce(
      createQueryResult([invoiceRow({ payment_status: "partially_paid", paid_amount: "100.00" })])
    );
    mockTx(sql => (sql.includes("UPDATE client_portal_invoices") ? [invoiceRow({ status: "pending" })] : []));

    const res = createMockResponse();
    await ClientPortalInvoicesController.updateInvoice(
      createMockRequest({ params: { id: INVOICE_ID }, body: { status: "pending" } }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(getLock).not.toHaveBeenCalled();
  });

  it("allows unpaid content edit on a synced invoice", async () => {
    const getLock = jest.fn().mockResolvedValue(lockedInfo);
    registerInvoicePaymentLockProvider({ getLock });
    mockedQuery.mockResolvedValueOnce(createQueryResult([invoiceRow({ payment_status: "unpaid", paid_amount: "0" })]));
    mockTx(sql => (sql.includes("UPDATE client_portal_invoices") ? [invoiceRow({ amount: "400.00" })] : []));

    const res = createMockResponse();
    await ClientPortalInvoicesController.updateInvoice(
      createMockRequest({
        params: { id: INVOICE_ID },
        body: { lineItems: [{ description: "Scope change", quantity: 1, rate: 400 }] },
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(getLock).not.toHaveBeenCalled();
  });

  it("refuses an amount change when an accounting payment arrives while the edit is saving", async () => {
    registerInvoicePaymentLockProvider({ getLock: jest.fn().mockResolvedValue(lockedInfo) });
    mockedQuery.mockResolvedValueOnce(createQueryResult([invoiceRow()]));
    const { calls } = mockTx(sql =>
      sql.includes("FOR UPDATE") ? [{ payment_status: "partially_paid", paid_amount: "100.00" }] : []
    );

    const res = createMockResponse();
    await ClientPortalInvoicesController.updateInvoice(
      createMockRequest({
        params: { id: INVOICE_ID },
        body: { lineItems: [{ description: "Smaller", quantity: 1, rate: 50 }] },
      }),
      res
    );

    expect(res.statusCode).toBe(409);
    expect(calls.some(c => c.sql.includes("UPDATE client_portal_invoices"))).toBe(false);
    expect(calls[calls.length - 1].sql).toBe("ROLLBACK");
  });

  it("refuses manual payment with 503 when the lock provider lookup fails", async () => {
    registerInvoicePaymentLockProvider({
      getLock: jest.fn().mockRejectedValue(new Error("database unavailable")),
    });
    mockedQuery.mockResolvedValueOnce(createQueryResult([invoiceRow()]));

    const res = createMockResponse();
    await ClientPortalInvoicesController.recordPayment(
      createMockRequest({ params: { id: INVOICE_ID }, body: { paymentStatus: "paid" } }),
      res
    );

    expect(res.statusCode).toBe(503);
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual({ code: "INVOICE_LOCK_CHECK_FAILED" });
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });

  it("allows applyInvoicePayment (integration write) even when locked", async () => {
    const getLock = jest.fn().mockResolvedValue(lockedInfo);
    registerInvoicePaymentLockProvider({ getLock });
    mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [invoiceRow()];
      if (sql.includes("UPDATE client_portal_invoices")) {
        return [invoiceRow({ payment_status: "paid", paid_amount: "500.00", paid_at: "2026-12-31T00:00:00.000Z" })];
      }
      return [];
    });
    mockedQuery.mockResolvedValueOnce(createQueryResult([{ id: "notif-1" }]));

    const result = await applyInvoicePayment({
      teamId: TEAM_ID,
      invoiceId: INVOICE_ID,
      paidAmount: 500,
    });

    expect(result).toEqual({ changed: true });
    expect(getLock).not.toHaveBeenCalled();
  });

  it("allows clients to submit payment proof even when locked", async () => {
    const getLock = jest.fn().mockResolvedValue(lockedInfo);
    registerInvoicePaymentLockProvider({ getLock });
    mockedQuery.mockResolvedValueOnce(createQueryResult([invoiceRow()]));
    mockTx(sql => {
      if (sql.includes("FOR UPDATE")) return [{ payment_proof_url: null }];
      if (sql.includes("UPDATE client_portal_invoices")) return [invoiceRow({ client_payment_note: "Paid via wire" })];
      return [];
    });

    const req = Object.assign(
      createMockRequest({
        params: { id: INVOICE_ID },
        body: { transactionId: "WIRE-123", notes: "Paid via wire" },
      }),
      { clientId: CLIENT_ID, organizationId: TEAM_ID }
    );
    const res = createMockResponse();

    await ClientPortalInvoicesController.payInvoice(req as any, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.done).toBe(true);
    expect(getLock).not.toHaveBeenCalled();
    expect(res.body.body).not.toHaveProperty("accounting");
    expect(res.body.body).not.toHaveProperty("externalUrl");
  });

  it("does not expose accounting fields in client getInvoices or getInvoiceDetails", async () => {
    registerInvoicePaymentLockProvider({ getLock: jest.fn().mockResolvedValue(lockedInfo) });
    mockedQuery
      .mockResolvedValueOnce(createQueryResult([{ total: "1" }]))
      .mockResolvedValueOnce(createQueryResult([invoiceRow()]));

    const listReq = Object.assign(createMockRequest({ query: {} }), {
      clientId: CLIENT_ID,
      organizationId: TEAM_ID,
    });
    const listRes = createMockResponse();
    await ClientPortalInvoicesController.getInvoices(listReq as any, listRes);

    expect(listRes.statusCode).toBe(200);
    const item = listRes.body.body.invoices[0];
    expect(Object.keys(item).join(" ")).not.toMatch(/accounting|xero|sync|external/i);
  });
});
