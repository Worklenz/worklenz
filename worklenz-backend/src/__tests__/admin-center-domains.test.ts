jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/domain-verification", () => ({
  ...jest.requireActual("../shared/domain-verification"),
  checkDnsChallenge: jest.fn(),
}));

import db from "../config/db";
import AdminCenterDomainsController from "../controllers/admin-center/admin-center-domains-controller";
import { checkDnsChallenge } from "../shared/domain-verification";

const query = db.query as jest.Mock;
const dns = checkDnsChallenge as jest.Mock;
const makeRes = () => {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => ((res.statusCode = code), res);
  res.send = (body: unknown) => ((res.body = body), res);
  return res;
};
const makeReq = (body = {}) => ({ params: { id: "d-1" }, body, user: { id: "u-1", owner_id: "owner-1" } }) as any;
const org = { rows: [{ id: "org-1" }], rowCount: 1 };
const none = { rows: [], rowCount: 0 };
const pending = { id: "d-1", domain: "acme.com", verification_token: "tok", verification_method: "DNS_TXT", status: "PENDING" };

beforeEach(() => {
  query.mockReset();
  dns.mockReset();
});

describe("claiming a domain", () => {
  it.each([
    ["not a domain", { domain: "nope" }, "INVALID"],
    ["a public suffix", { domain: "co.uk" }, "PUBLIC_SUFFIX"],
    ["proof by mailbox", { domain: "acme.com", verification_method: "EMAIL" }, "UNSUPPORTED_METHOD"],
  ])("refuses %s", async (_label, body, code) => {
    query.mockResolvedValueOnce(org);
    const res = makeRes();
    await AdminCenterDomainsController.add(makeReq(body), res);
    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual({ code });
  });

  it("refuses a public mailbox provider and a domain another organization verified", async () => {
    query.mockResolvedValueOnce(org).mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
    const provider = makeRes();
    await AdminCenterDomainsController.add(makeReq({ domain: "gmail.com" }), provider);
    expect(provider.body.body).toEqual({ code: "PUBLIC_PROVIDER" });

    query.mockResolvedValueOnce(org).mockResolvedValueOnce(none).mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
    const taken = makeRes();
    await AdminCenterDomainsController.add(makeReq({ domain: "acme.com" }), taken);
    expect(taken.body.body).toEqual({ code: "TAKEN" });
  });
});

describe("verifying a domain", () => {
  it("does not touch another organization's claim", async () => {
    query.mockResolvedValueOnce(org).mockResolvedValueOnce(none);
    const res = makeRes();
    await AdminCenterDomainsController.verify(makeReq(), res);
    expect(res.statusCode).toBe(404);
    expect(query.mock.calls[1][1]).toEqual(["d-1", "org-1"]);
    expect(dns).not.toHaveBeenCalled();
  });

  it.each([
    ["the record is missing", () => dns.mockResolvedValueOnce(false), "DNS_RECORD_NOT_FOUND"],
    ["the lookup fails", () => dns.mockRejectedValueOnce(new Error("SERVFAIL")), "DNS_LOOKUP_FAILED"],
  ])("stays unverified when %s", async (_label, arrange, code) => {
    arrange();
    query.mockResolvedValueOnce(org).mockResolvedValueOnce({ rows: [pending], rowCount: 1 }).mockResolvedValue(none);
    const res = makeRes();
    await AdminCenterDomainsController.verify(makeReq(), res);
    expect(res.body.body).toEqual({ code });
    expect(query.mock.calls.some(call => String(call[0]).includes("status = 'VERIFIED'"))).toBe(false);
    // A parallel attempt that succeeded meanwhile must not be undone.
    const update = query.mock.calls.find(call => String(call[0]).includes("'FAILED'"));
    if (code === "DNS_RECORD_NOT_FOUND") expect(update?.[0]).toContain("status <> 'VERIFIED'");
  });

  it("reports TAKEN when another organization verified it first", async () => {
    dns.mockResolvedValueOnce(true);
    query
      .mockResolvedValueOnce(org)
      .mockResolvedValueOnce({ rows: [pending], rowCount: 1 })
      .mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "23505" }));
    const res = makeRes();
    await AdminCenterDomainsController.verify(makeReq(), res);
    expect(res.body.body).toEqual({ code: "TAKEN" });
  });

  it("stops showing the challenge once verified", async () => {
    dns.mockResolvedValueOnce(true);
    query
      .mockResolvedValueOnce(org)
      .mockResolvedValueOnce({ rows: [pending], rowCount: 1 })
      .mockResolvedValueOnce(none)
      .mockResolvedValueOnce({ rows: [{ ...pending, status: "VERIFIED" }], rowCount: 1 });
    const res = makeRes();
    await AdminCenterDomainsController.verify(makeReq(), res);
    expect(res.body.done).toBe(true);
    expect(res.body.body.dns_record).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain("tok");
  });
});
