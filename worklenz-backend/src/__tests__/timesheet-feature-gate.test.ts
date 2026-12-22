// Legacy plan checks only apply to cloud deployments; self-hosted grants Business to everyone.
process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

import { FEATURE_REGISTRY } from "../shared/entitlements/feature-registry";
import { canUseFeature, requireFeature } from "../shared/entitlements/gates";

jest.mock("../shared/paddle-utils");
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));

const pro = { subscription_type: "PADDLE", plan_name: "Pro" };
const business = { subscription_type: "PADDLE", plan_name: "Business Plan" };
const free = { subscription_type: "FREE" };

const makeRes = () => {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
};

const callGate = (user: unknown) => {
  const res = makeRes();
  const next = jest.fn();
  requireFeature("timesheet_approvals")({ user } as any, res, next);
  return { res, next };
};

afterEach(() => {
  delete process.env.ENTITLEMENTS_ENFORCE;
  process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";
});

describe("timesheet_approvals feature key", () => {
  it("is registered as Business and enforced without ENTITLEMENTS_ENFORCE", () => {
    expect(FEATURE_REGISTRY.timesheet_approvals).toEqual({ minTier: "business", alwaysEnforce: true });
  });

  it.each([
    ["ENTITLEMENTS_ENFORCE off", undefined],
    ["ENTITLEMENTS_ENFORCE on", "on"],
  ])("gated route: Pro gets 403, Free gets 403, Business gets 200 (%s)", (_label, enforce) => {
    if (enforce) process.env.ENTITLEMENTS_ENFORCE = enforce;

    const proResult = callGate(pro);
    expect(proResult.next).not.toHaveBeenCalled();
    expect(proResult.res.status).toHaveBeenCalledWith(403);

    const freeResult = callGate(free);
    expect(freeResult.next).not.toHaveBeenCalled();
    expect(freeResult.res.status).toHaveBeenCalledWith(403);

    const businessResult = callGate(business);
    expect(businessResult.next).toHaveBeenCalledTimes(1);
    expect(businessResult.res.status).not.toHaveBeenCalled();
  });

  it("allows a self-hosted install even with a Free subscription row", () => {
    process.env.WORKLENZ_DEPLOYMENT_MODE = "self_hosted";
    expect(canUseFeature(free, "timesheet_approvals")).toBe(true);
    const result = callGate(free);
    expect(result.next).toHaveBeenCalledTimes(1);
  });

  it("returns 401 without a user and denies without subscription data", () => {
    const res = makeRes();
    const next = jest.fn();
    requireFeature("timesheet_approvals")({} as any, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
    expect(canUseFeature(null, "timesheet_approvals")).toBe(false);
  });
});
