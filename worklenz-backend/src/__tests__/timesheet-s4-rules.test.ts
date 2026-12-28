jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../shared/paddle-utils");

import timesheetsApiRouter from "../routes/apis/timesheets-api-router";
import TimesheetsController from "../controllers/timesheets-controller";
import { getSubmitBlock, getWeekWindow, isWeekInWindow, SubmitCheckInput } from "../shared/timesheet-submit-rules";

const H = 3600;
const base: SubmitCheckInput = {
  status: "open", weekStart: "2026-03-16", today: "2026-03-25", timerRunning: false,
  requiredSeconds: 40 * H, reportedSeconds: 20 * H, strictSubmit: false,
};

describe("getSubmitBlock", () => {
  it.each([
    ["short week is fine", {}, null],
    ["exactly required", { reportedSeconds: 40 * H }, null],
    ["one second over", { reportedSeconds: 40 * H + 1 }, "OVER_REQUIRED"],
    ["nothing logged", { reportedSeconds: 0 }, "NOTHING_LOGGED"],
    ["zero required and zero reported is fine", { requiredSeconds: 0, reportedSeconds: 0 }, null],
    ["strict and short", { strictSubmit: true }, "STRICT_SUBMIT_SHORT"],
    ["strict and exact", { strictSubmit: true, reportedSeconds: 40 * H }, null],
    ["strict and over reports OVER_REQUIRED", { strictSubmit: true, reportedSeconds: 41 * H }, "OVER_REQUIRED"],
    ["future week", { weekStart: "2026-03-30" }, "FUTURE_WEEK"],
    ["timer running", { timerRunning: true }, "TIMER_RUNNING"],
    ["rejected can be submitted", { status: "rejected" }, null],
    ["submitted", { status: "submitted" }, "INVALID_STATE"],
    ["approved", { status: "approved" }, "INVALID_STATE"],
    ["state wins over everything else", { status: "approved", weekStart: "2026-03-30", timerRunning: true }, "INVALID_STATE"],
  ] as Array<[string, Partial<SubmitCheckInput>, string | null]>)("%s", (_name, over, expected) => {
    expect(getSubmitBlock({ ...base, ...over })).toBe(expected);
  });
});

describe("week window", () => {
  const window = getWeekWindow("2026-03-25", 1, 3, 3); // Wednesday; weeks start Monday
  it("is centred on the week that contains today", () => {
    expect(window).toEqual({ earliest: "2026-03-02", latest: "2026-04-13", currentWeekStart: "2026-03-23" });
  });
  it("includes both edges and excludes one week beyond", () => {
    expect(isWeekInWindow("2026-03-02", window)).toBe(true);
    expect(isWeekInWindow("2026-04-13", window)).toBe(true);
    expect(isWeekInWindow("2026-02-23", window)).toBe(false);
    expect(isWeekInWindow("2026-04-20", window)).toBe(false);
  });
});

describe("router wiring", () => {
  type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: unknown[] } };
  const routes = (timesheetsApiRouter as unknown as { stack: Layer[] }).stack
    .filter(layer => layer.route)
    .map(layer => ({ path: layer.route!.path, method: Object.keys(layer.route!.methods)[0], handlers: layer.route!.stack.length }));

  it("exposes the eight endpoints; only submit and recall carry the Business gate", () => {
    expect(routes).toEqual([
      { path: "/me/capabilities", method: "get", handlers: 1 },
      { path: "/my", method: "get", handlers: 1 },
      { path: "/my/:week/submit", method: "post", handlers: 2 },
      { path: "/my/:week/recall", method: "post", handlers: 2 },
      { path: "/my/:week/cells", method: "put", handlers: 1 },
      { path: "/my/entries", method: "post", handlers: 1 },
      { path: "/my/entries/:id", method: "patch", handlers: 1 },
      { path: "/my/entries/:id", method: "delete", handlers: 1 },
    ]);
  });
});

describe("controller error mapping", () => {
  const makeRes = () => {
    const res: { status: jest.Mock; send: jest.Mock } = { status: jest.fn(), send: jest.fn() };
    res.status.mockReturnValue(res);
    res.send.mockReturnValue(res);
    return res;
  };

  it("rejects a malformed version with 400 before touching the service", async () => {
    const res = makeRes();
    await TimesheetsController.submit({ body: { version: "2" }, params: { week: "2026-03-16" }, user: {} } as never, res as never);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send.mock.calls[0][0]).toMatchObject({ done: false, body: { code: "INVALID_VERSION" } });
  });
});
