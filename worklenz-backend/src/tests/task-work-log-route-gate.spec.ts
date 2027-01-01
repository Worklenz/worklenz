process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: {
    query: jest.fn(),
    pool: { connect: jest.fn() },
  },
}));

import taskWorkLogApiRouter from "../routes/apis/task-work-log-api-router";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const handlersFor = (method: "post", path: string): Function[] => {
  const layer = (taskWorkLogApiRouter as any).stack.find(
    (item: any) => item.route?.path === path && item.route.methods[method]
  );
  expect(layer).toBeDefined();
  return layer.route.stack.map((item: any) => item.handle);
};

const runFirstHandler = (user: any) => {
  const [featureGate] = handlersFor("post", "/");
  const req = createMockRequest({ user, method: "POST" });
  const res = createMockResponse();
  const next = jest.fn();
  featureGate(req, res, next);
  return { res, next };
};

afterEach(() => {
  delete process.env.ENTITLEMENTS_ENFORCE;
});

describe("POST /task-time-log feature gate", () => {
  it("is registered before validation and access checks", () => {
    const [featureGate] = handlersFor("post", "/");
    expect(featureGate).toBeInstanceOf(Function);

    const { res, next } = runFirstHandler({ subscription_type: "FREE" });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();

    const overridden = runFirstHandler({ subscription_type: "FREE", business_plan_override: true });
    expect(overridden.res.status).toHaveBeenCalledWith(403);
    expect(overridden.next).not.toHaveBeenCalled();
  });

  it("uses the legacy non-Free fallback while entitlement enforcement is off", () => {
    for (const user of [
      { subscription_type: "PADDLE", plan_name: "Pro" },
      { subscription_type: "TRIAL" },
      { subscription_type: "CUSTOM", plan_name: "Pro Plan" },
    ]) {
      const { res, next } = runFirstHandler(user);
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    }
  });

  it("uses resolved entitlements while enforcing, including a Business override on a Free license key", () => {
    process.env.ENTITLEMENTS_ENFORCE = "on";

    for (const user of [
      { subscription_type: "FREE", business_plan_override: true },
      { subscription_type: "PADDLE", plan_name: "Pro" },
      { subscription_type: "CUSTOM", plan_name: "Pro Plan" },
      { subscription_type: "LIFE_TIME_DEAL", is_ltd: true, redeemed_codes_count: 1 },
    ]) {
      const { res, next } = runFirstHandler(user);
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    }

    const denied = runFirstHandler({ subscription_type: "FREE" });
    expect(denied.res.status).toHaveBeenCalledWith(403);
    expect(denied.next).not.toHaveBeenCalled();
  });
});
