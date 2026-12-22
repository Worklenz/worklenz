import db from "../config/db";
import { PlanTrialService } from "../services/plan-trial-service";
import { applyPlanDowngrade } from "../services/plan-downgrade-service";

jest.mock("../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../services/plan-downgrade-service", () => ({ applyPlanDowngrade: jest.fn() }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));

describe("trial expiry", () => {
  it("rolls back a failed downgrade and continues processing other organizations", async () => {
    const first = { query: jest.fn().mockResolvedValue({ rows: [{ id: "trial-1" }] }), release: jest.fn() };
    const second = { query: jest.fn().mockResolvedValue({ rows: [{ id: "trial-2" }] }), release: jest.fn() };
    (db.query as jest.Mock).mockResolvedValue({ rows: [{ user_id: "owner-1" }, { user_id: "owner-2" }] });
    (db.connect as jest.Mock).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    (applyPlanDowngrade as jest.Mock).mockRejectedValueOnce(new Error("temporary failure")).mockResolvedValueOnce({});

    await expect(PlanTrialService.expireOverdueTrialsWithOwners()).resolves.toEqual(["owner-2"]);
    expect(first.query).toHaveBeenCalledWith("ROLLBACK");
    expect(first.query).not.toHaveBeenCalledWith("COMMIT");
    expect(second.query).toHaveBeenCalledWith("COMMIT");
    expect(applyPlanDowngrade).toHaveBeenCalledWith("owner-2", "trial_expired", second);
    expect(first.release).toHaveBeenCalled();
    expect(second.release).toHaveBeenCalled();
  });
});
