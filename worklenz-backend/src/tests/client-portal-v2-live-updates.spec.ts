jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/io", () => ({ __esModule: true, IO: { emit: jest.fn(), emitToRoom: jest.fn() } }));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn() }));
jest.mock("../cron_jobs/helpers", () => ({ __esModule: true, getClientPortalBaseUrl: () => "https://portal.test" }));

import db from "../config/db";
import { emitPortalDataUpdated } from "../services/client-portal-v2/notify.service";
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
    expect(mockedQuery).toHaveBeenCalledTimes(2); // that something changed, then which item
    for (const [sql, params] of mockedQuery.mock.calls) {
      expect(sql).toContain("$6::boolean IS NOT TRUE OR (cc.role = 'admin' OR cc.sees_billing)");
      expect(params[5]).toBe(billingOnly);
    }
  });
});
