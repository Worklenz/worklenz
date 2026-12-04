import express from "express";
import { AddressInfo } from "net";

import PlanTrialController from "../controllers/plan-trial-controller";
import upgradeRequestRateLimiter, { UPGRADE_REQUESTS_PER_HOUR } from "../middlewares/upgrade-request-rate-limiter";
import planTrialApiRouter from "../routes/apis/plan-trial-api-router";

jest.mock("../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../controllers/plan-trial-controller", () => {
  const handler = jest.fn((_req, res) => res.status(200).send({ done: true }));
  return {
    __esModule: true,
    default: {
      checkBusinessTrialEligibility: handler,
      startBusinessTrial: handler,
      getTrialStatus: handler,
      cancelTrial: handler,
      convertTrial: handler,
      markEndScreenSeen: handler,
      getTrialStats: handler,
    },
  };
});

const post = async (app: express.Express, path: string, headers: Record<string, string>) => {
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    return (await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers })).status;
  } finally {
    server.close();
  }
};

const appWithUser = () => {
  const app = express();
  app.use((req: any, _res, next) => {
    req.user = {
      id: req.headers["x-user"],
      owner: req.headers["x-role"] === "owner",
      is_admin: req.headers["x-role"] === "admin",
    };
    next();
  });
  return app;
};

describe("LTD upgrade route guards", () => {
  it("lets only owners and admins mark the trial end screen as seen", async () => {
    const app = appWithUser();
    app.use("/plan-trial", planTrialApiRouter);
    const markSeen = PlanTrialController.markEndScreenSeen as jest.Mock;

    expect(await post(app, "/plan-trial/mark-end-screen-seen", { "x-user": "m", "x-role": "member" })).toBe(401);
    expect(markSeen).not.toHaveBeenCalled();
    expect(await post(app, "/plan-trial/mark-end-screen-seen", { "x-user": "a", "x-role": "admin" })).toBe(200);
    expect(await post(app, "/plan-trial/mark-end-screen-seen", { "x-user": "o", "x-role": "owner" })).toBe(200);
  });

  it("limits upgrade requests per member", async () => {
    const app = appWithUser();
    app.post("/request", upgradeRequestRateLimiter, (_req, res) => res.sendStatus(200));

    for (let i = 0; i < UPGRADE_REQUESTS_PER_HOUR; i++) {
      expect(await post(app, "/request", { "x-user": "member-1" })).toBe(200);
    }
    expect(await post(app, "/request", { "x-user": "member-1" })).toBe(429);
    expect(await post(app, "/request", { "x-user": "member-2" })).toBe(200);
  });
});
