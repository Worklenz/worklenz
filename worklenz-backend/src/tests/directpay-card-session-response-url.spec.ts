/**
 * DirectPay's card-add server response (POSTed to response_url) carries no order_id, so the
 * session's order id must travel in response_url for the webhook to find the checkout.
 */
jest.mock("axios", () => ({ __esModule: true, default: { post: jest.fn() } }));
jest.mock("../shared/email", () => ({ sendEmail: jest.fn() }));
jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(async (sql: string) => {
      if (sql.includes("FROM licensing_directpay_cards")) return { rows: [] };
      return { rows: [] };
    }),
  },
}));

import axios from "axios";
import db from "../config/db";
import BillingController from "../controllers/billing-controller";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

describe("DirectPay card-add session", () => {
  beforeAll(() => {
    process.env.DP_MERCHANT_ID = "merchant";
    process.env.DP_SECRET_KEY = "secret";
    process.env.ADMIN_BACKEND_URL = "https://admin.example.com/";
  });

  it("puts the session's order id in response_url", async () => {
    const post = axios.post as jest.Mock;
    post.mockResolvedValue({ data: { status: 200, data: { link: "https://pay.example" } } });
    const res = { status: jest.fn(), send: jest.fn() };
    res.status.mockReturnValue(res);

    await BillingController.createCardAddSession(
      { body: { amount: 10 }, user: { id: "user-1", owner_id: "owner-1", email: "o@example.com", name: "Owner" } } as unknown as IWorkLenzRequest,
      res as unknown as IWorkLenzResponse
    );

    const payload = JSON.parse(Buffer.from(post.mock.calls[0][1], "base64").toString("utf8"));
    const sessionInsert = (db.query as jest.Mock).mock.calls.find(([sql]) => String(sql).includes("INSERT INTO licensing_directpay_sessions"));
    const storedOrderId = sessionInsert?.[1]?.[0];

    expect(storedOrderId).toBe(payload.order_id);
    expect(payload.response_url).toBe(
      `https://admin.example.com/directpay-webhook/card-response?order_id=${encodeURIComponent(payload.order_id)}`
    );
  });
});
