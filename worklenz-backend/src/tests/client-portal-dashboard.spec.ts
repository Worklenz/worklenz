jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../services/token-service", () => ({ __esModule: true, default: {} }));

import db from "../config/db";
import ClientPortalDashboardController from "../controllers/client-portal/client-portal-dashboard-controller";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const mockedQuery = db.query as jest.Mock;

const dashboard = async (invoicesVisible: boolean, seesBilling = true) => {
  mockedQuery.mockReset();
  mockedQuery.mockImplementation(async (sql: string) => {
    if (/client_portal_client_settings/.test(sql)) return createQueryResult([{ show_invoices: invoicesVisible }]);
    if (/client_portal_invoices/.test(sql)) {
      return createQueryResult([
        { currency: "USD", total_invoices: 3, unpaid_invoices: 2, unpaid_amount: "1800.00" },
        { currency: "LKR", total_invoices: 1, unpaid_invoices: 0, unpaid_amount: "0" },
      ]);
    }
    if (/FROM clients c/.test(sql)) return createQueryResult([{ client_id: "client-1", team_id: "team-1" }]);
    return createQueryResult([{}]);
  });
  const req = Object.assign(createMockRequest(), { clientId: "client-1", organizationId: "team-1", clientSubject: { role: "member", canApprove: false, seesBilling } }) as any;
  const res = createMockResponse();
  await ClientPortalDashboardController.getDashboard(req, res);
  return res;
};

describe("ClientPortalDashboardController.getDashboard", () => {
  it("neither reads nor returns invoice figures when invoices are turned off", async () => {
    const res = await dashboard(false);
    expect(res.body.done).toBe(true);
    expect(Object.keys(res.body.body).filter(key => /invoice|unpaid/i.test(key))).toEqual([]);
    expect(mockedQuery.mock.calls.some(([sql]) => /client_portal_invoices/.test(sql))).toBe(false);
  });

  it("neither reads nor returns invoice figures for someone without billing access", async () => {
    const res = await dashboard(true, false);
    expect(res.body.done).toBe(true);
    expect(Object.keys(res.body.body).filter(key => /invoice|unpaid/i.test(key))).toEqual([]);
    expect(mockedQuery.mock.calls.some(([sql]) => /client_portal_invoices/.test(sql))).toBe(false);
  });

  it("reports issued invoices with what is owed per currency when they are turned on", async () => {
    const res = await dashboard(true);
    expect(res.body.body).toMatchObject({
      totalInvoices: 4,
      unpaidInvoices: 2,
      unpaidByCurrency: [{ currency: "USD", amount: 1800 }],
    });
    const sql = mockedQuery.mock.calls.map(([text]) => String(text)).find(text => /client_portal_invoices/.test(text));
    expect(sql).toContain("(i.deleted_at IS NULL AND i.status <> 'draft')");
    expect(sql).toContain("GROUP BY 1");
  });
});
