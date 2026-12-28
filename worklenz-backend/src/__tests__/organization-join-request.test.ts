jest.mock("../config/db", () => {
  const query = jest.fn();
  // Saving runs on one dedicated client; its statements share the query mock.
  const connect = jest.fn(async () => ({
    query: (sql: string, params?: unknown[]) =>
      (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) ? Promise.resolve({}) : query(sql, params)),
    release: jest.fn(),
  }));
  return { __esModule: true, default: { query, pool: { connect } } };
});
jest.mock("../shared/email", () => ({ sendEmail: jest.fn() }));
jest.mock("../services/notifications/notifications.service", () => ({
  NotificationsService: { createNotification: jest.fn() },
}));
jest.mock("../controllers/team-members-controller", () => ({ __esModule: true, default: { create: jest.fn() } }));

import db from "../config/db";
import OrganizationJoinController from "../controllers/organization-join-controller";
import { NotificationsService } from "../services/notifications/notifications.service";
import { sendEmail } from "../shared/email";

const query = db.query as jest.Mock;
const makeRes = () => {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => ((res.statusCode = code), res);
  res.send = (body: unknown) => ((res.body = body), res);
  return res;
};
const makeReq = () => ({ params: { id: "req-1" }, body: { organization_id: "org-1" }, user: { id: "u-2", name: "Cal", owner_id: "owner-1" } }) as any;
const discovered = { rows: [{ organizations: [{ organization_id: "org-1", request_pending: false }] }] };
const flush = () => new Promise(resolve => setImmediate(resolve));

beforeEach(() => {
  query.mockReset();
  jest.mocked(sendEmail).mockReset();
  jest.mocked(NotificationsService.createNotification).mockReset();
});

describe("OrganizationJoinController.requestToJoin", () => {
  it("refuses a new request shortly after a rejection", async () => {
    query
      .mockResolvedValueOnce(discovered)
      .mockResolvedValueOnce({ rows: [] }) // lock
      .mockResolvedValueOnce({ rows: [{ organization_id: "org-1" }] });

    const res = makeRes();
    await OrganizationJoinController.requestToJoin(makeReq(), res);

    expect(res.body.done).toBe(false);
    expect(res.body.body).toEqual({ code: "RECENTLY_DECLINED" });
    expect(query.mock.calls[1][0]).toContain("pg_advisory_xact_lock"); // checked under the lock
    expect(query).toHaveBeenCalledTimes(3); // nothing inserted
  });

  it("does not notify admins again when a parallel request was saved first", async () => {
    query
      .mockResolvedValueOnce(discovered)
      .mockResolvedValueOnce({ rows: [] }) // lock
      .mockResolvedValueOnce({ rows: [] }) // no recent rejection
      .mockResolvedValueOnce({ rows: [] }); // insert found a pending request

    const res = makeRes();
    await OrganizationJoinController.requestToJoin(makeReq(), res);
    await flush();

    expect(res.body.done).toBe(true);
    expect(NotificationsService.createNotification).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("notifies admins in the app and by email", async () => {
    query
      .mockResolvedValueOnce(discovered)
      .mockResolvedValueOnce({ rows: [] }) // lock
      .mockResolvedValueOnce({ rows: [] }) // no recent rejection
      .mockResolvedValueOnce({ rows: [{ email: "cal@acme.com" }] }) // insert
      .mockResolvedValueOnce({ rows: [{ id: "admin-1", email: "boss@acme.com", team_id: "team-1" }] });

    const res = makeRes();
    await OrganizationJoinController.requestToJoin(makeReq(), res);
    await flush();

    expect(res.body.done).toBe(true);
    expect(NotificationsService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "admin-1", teamId: "team-1", messageKey: "notifications.joinRequestReceived" }),
    );
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: ["boss@acme.com"] }));
  });
});

describe("OrganizationJoinController.reject", () => {
  it("emails the person who asked", async () => {
    query.mockResolvedValueOnce({ rows: [{ id: "req-1", email: "cal@acme.com", organization_name: "Acme" }], rowCount: 1 });

    await OrganizationJoinController.reject(makeReq(), makeRes());
    await flush();

    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: ["cal@acme.com"] }));
  });
});
