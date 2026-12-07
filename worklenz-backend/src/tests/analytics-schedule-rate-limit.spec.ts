jest.unmock("express");
jest.unmock("express-rate-limit");
jest.unmock("../middlewares/analytics-schedule-rate-limiter");
jest.unmock("../routes/apis/reporting-analytics-api-router");
jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../redis/analytics-cache", () => ({
  withLastUpdated: (_key: string, handler: unknown) => handler,
}));
jest.mock("../shared/entitlements/gates", () => ({
  requireFeature: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  teamCanUseFeature: jest.fn(async () => true),
}));
jest.mock("../middlewares/validators/organization-permission-validator", () => ({
  viewReportsValidator: (_req: unknown, _res: unknown, next: () => void) => next(),
  viewFinanceValidator: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock("../middlewares/analytics-project-access", () => ({
  __esModule: true,
  default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import reportingAnalyticsApiRouter from "../routes/apis/reporting-analytics-api-router";
import { analyticsScheduleWriteRateLimiter } from "../middlewares/analytics-schedule-rate-limiter";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const handlersFor = (method: "post" | "patch", path: string): Function[] => {
  const layer = (reportingAnalyticsApiRouter as any).stack.find(
    (item: any) => item.route?.path === path && item.route.methods[method]
  );
  expect(layer).toBeDefined();
  return layer.route.stack.map((item: any) => item.handle);
};

describe("analytics schedule write rate limiter", () => {
  it("runs before other POST /schedules handlers", () => {
    expect(handlersFor("post", "/schedules")[0]).toBe(analyticsScheduleWriteRateLimiter);
  });

  it("runs before other PATCH /schedules/:id handlers", () => {
    expect(handlersFor("patch", "/schedules/:id")[0]).toBe(analyticsScheduleWriteRateLimiter);
  });

  it("limits each user to 20 schedule writes per minute", async () => {
    const call = (id: string) =>
      new Promise<number>(resolve => {
        const req = createMockRequest({ user: { id }, method: "POST" });
        Object.assign(req, {
          ip: "127.0.0.1",
          app: { get: () => undefined },
          headers: {},
          socket: {},
        });
        const res = createMockResponse();
        res.status = jest.fn().mockImplementation((code: number) => {
          res.statusCode = code;
          return res;
        });
        res.send = jest.fn().mockImplementation(() => {
          resolve(res.statusCode);
          return res;
        });
        res.json = res.send;
        res.set = res.setHeader = res.header = jest.fn().mockReturnValue(res);
        analyticsScheduleWriteRateLimiter(req, res, () => resolve(200));
      });

    for (let i = 0; i < 20; i++) {
      expect(await call("schedule-user")).toBe(200);
    }
    expect(await call("schedule-user")).toBe(429);
    expect(await call("other-user")).toBe(200);
  });
});
