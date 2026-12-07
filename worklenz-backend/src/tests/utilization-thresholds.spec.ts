import db from "../config/db";
import AdminCenterOrganizationController from "../controllers/admin-center/admin-center-organization-controller";
import { logAuditEvent } from "../services/audit-log.service";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

jest.mock("../config/db", () => ({ query: jest.fn() }));
jest.mock("../services/audit-log.service", () => ({ logAuditEvent: jest.fn(), actorFromSessionUser: jest.fn() }));

describe("organization utilization thresholds", () => {
  const query = db.query as jest.Mock;
  const user = { id: "user", owner_id: "owner", organization_id: "org" };

  beforeEach(() => query.mockReset());

  it.each([
    [{}],
    [{ min: "90", max: 110 }],
    [{ min: -1, max: 110 }],
    [{ min: 110, max: 110 }],
    [{ min: 90, max: 1001 }],
  ])("refuses %j", async body => {
    const res = createMockResponse();

    await AdminCenterOrganizationController.updateUtilizationThresholds(createMockRequest({ user, body }), res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("saves a valid band for the owner's organization", async () => {
    const saved = { utilization_optimal_min_threshold_percent: "80", utilization_optimal_max_threshold_percent: "100" };
    query.mockResolvedValueOnce({ rows: [{ ...saved, previous_min: "90", previous_max: "110" }] });
    const res = createMockResponse();

    await AdminCenterOrganizationController.updateUtilizationThresholds(
      createMockRequest({ user, body: { min: 80, max: 100 } }), res
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(query.mock.calls[0][1]).toEqual([80, 100, "owner"]);
    expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      oldValue: '{"min":90,"max":110}', newValue: '{"min":80,"max":100}',
    }));
    expect(res.body.body).toEqual(saved);
  });
});
