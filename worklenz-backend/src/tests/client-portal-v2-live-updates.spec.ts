jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { emit: jest.fn(), emitToRoom: jest.fn() } }));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn() }));
jest.mock("../cron_jobs/helpers", () => ({ __esModule: true, getClientPortalBaseUrl: () => "https://portal.test" }));

import db from "../config/db";
import { IO } from "../shared/io";
import { emitPortalDataUpdated, emitPortalSettingsUpdated } from "../services/client-portal-v2/notify.service";
import { createQueryResult } from "./utils/db-mock";

const mockedQuery = db.query as jest.Mock;

describe("live updates to client contacts", () => {
  beforeEach(() => mockedQuery.mockReset().mockResolvedValue(createQueryResult([])));

  it.each([
    ["invoice", true],
    ["approval", false],
  ])("sends an %s update to people with billing access only: %s", async (type, billingOnly) => {
    await emitPortalDataUpdated({
      teamId: "team-1", clientId: "client-1", projectId: "project-1", type, referenceId: "ref-1", source: "client",
    });
    const contactQueries = mockedQuery.mock.calls.filter(([sql]) => !sql.includes("account_owner_id"));
    expect(contactQueries).toHaveLength(2); // that something changed, then which item
    for (const [sql, params] of contactQueries) {
      expect(sql).toContain("$6::boolean IS NOT TRUE OR (cc.role = 'admin' OR cc.sees_billing)");
      expect(params[5]).toBe(billingOnly);
    }
  });
});

describe("telling open portals that what clients get changed", () => {
  const rooms = () => (IO.emitToRoom as jest.Mock).mock.calls.map(([room, , payload]) => [room, payload.type]);
  beforeEach(() => {
    (IO.emitToRoom as jest.Mock).mockClear();
    mockedQuery.mockReset().mockImplementation(async (sql: string) =>
      createQueryResult(
        sql.includes("DISTINCT cc.client_id") ? [{ client_id: "client-1" }, { client_id: "client-2" }]
          : sql.includes("DISTINCT cc.id") ? [{ id: "contact-1" }] : []
      )
    );
  });

  it("reaches every client for a workspace setting, and one client for its own", async () => {
    await emitPortalSettingsUpdated("team-1", null);
    expect(rooms()).toEqual([
      ["client_portal_team:team-1", "settings"],
      ["client_portal_client:team-1:client-1", "settings"],
      ["client_portal_client:team-1:client-2", "settings"],
    ]);
    (IO.emitToRoom as jest.Mock).mockClear();
    await emitPortalSettingsUpdated("team-1", "client-1");
    expect(rooms()).toEqual([["client_portal_team:team-1", "settings"], ["client_portal_contact:team-1:client-1:contact-1", "settings"]]);
  });
});

describe("live updates to the account owner", () => {
  const emitted = (IO.emit as jest.Mock);
  const update = (type: string) => ({
    teamId: "team-1", clientId: "client-1", projectId: null, type, referenceId: "ref-1", source: "staff" as const,
  });

  beforeEach(() => {
    emitted.mockClear();
    mockedQuery.mockReset().mockImplementation(async (sql: string) =>
      createQueryResult(sql.includes("account_owner_id") ? [{ socket_id: "owner-socket" }] : [])
    );
  });

  it("reaches them directly, once, also when they are already a notification recipient", async () => {
    await emitPortalDataUpdated(update("change_request"));
    expect(emitted.mock.calls.map(call => call[1])).toEqual(["owner-socket"]);

    emitted.mockClear();
    await emitPortalDataUpdated(update("change_request"), { staffSocketIds: ["admin-socket", "owner-socket"] });
    expect(emitted.mock.calls.map(call => call[1])).toEqual(["admin-socket", "owner-socket"]);
  });

  it("leaves out invoices, which are Owner/Admin only", async () => {
    await emitPortalDataUpdated(update("invoice"));
    expect(emitted).not.toHaveBeenCalled();
  });
});
