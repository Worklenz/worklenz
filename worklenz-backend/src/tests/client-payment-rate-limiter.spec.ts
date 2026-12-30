import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { clientPaymentDetailsLimiter } from "../middlewares/client-payment-rate-limiter";

describe("clientPaymentDetailsLimiter", () => {
  const app = express();
  app.post(
    "/invoices/:id/pay",
    (req, _res, next) => {
      Object.assign(req, { clientSubject: { contactId: req.headers["x-contact"] } });
      next();
    },
    clientPaymentDetailsLimiter,
    (_req, res) => res.json({ done: true })
  );
  let server: Server;
  beforeAll(done => {
    server = app.listen(0, "127.0.0.1", done);
  });
  afterAll(done => {
    server.close(done);
  });

  const pay = async (contact: string, invoice: string) => {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/invoices/${invoice}/pay`, {
      method: "POST",
      headers: { "x-contact": contact, connection: "close" },
    });
    return { status: res.status, body: await res.json() };
  };

  it("stops one person after 10 submissions over all invoices, without affecting a colleague", async () => {
    for (let i = 0; i < 10; i += 1) expect((await pay("ada", `inv-${i}`)).status).toBe(200);

    const refused = await pay("ada", "inv-other");
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ done: false, body: { code: "RATE_LIMITED" } });

    expect((await pay("ben", "inv-1")).status).toBe(200);
  });
});
