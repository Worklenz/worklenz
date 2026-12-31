jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn() }));

import db from "../config/db";
import ScheduleControllerV2 from "../controllers/schedule-v2/schedule-controller";

const query = db.query as jest.Mock;
const user = { id: "u", owner_id: "owner" };

function response() {
  const res = { status: jest.fn(), send: jest.fn() };
  res.status.mockReturnValue(res);
  res.send.mockReturnValue(res);
  return res;
}

function mockOrg(options: { workingDays?: Record<string, boolean> | null; holidays?: Array<{ date: string; is_recurring: boolean }>; org?: boolean } = {}) {
  query.mockReset();
  query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM organizations")) return { rows: options.org === false ? [] : [{ id: "org-1" }] };
    if (sql.includes("FROM organization_working_days")) {
      return {
        rows: options.workingDays === null ? [] : [options.workingDays ?? {
          monday: true, tuesday: true, wednesday: true, thursday: true, friday: true, saturday: false, sunday: false,
        }],
      };
    }
    if (sql.includes("FROM organization_holidays")) return { rows: options.holidays ?? [] };
    return { rows: [] };
  });
}

const get = async (q: Record<string, unknown>) => {
  const res = response();
  await ScheduleControllerV2.getCalendar({ query: q, user } as any, res as any);
  return res;
};

describe("GET /calendar (working weekdays and holidays of a range)", () => {
  it("returns the working weekdays and the holidays inside the range", async () => {
    mockOrg({ holidays: [{ date: "2026-12-25", is_recurring: false }] });

    const res = await get({ startDate: "2026-12-01", endDate: "2026-12-31" });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send.mock.calls[0][0].body).toEqual({
      working_days: ["monday", "tuesday", "wednesday", "thursday", "friday"],
      holidays: ["2026-12-25"],
    });
  });

  it("repeats a recurring holiday in every year of the range", async () => {
    mockOrg({ holidays: [{ date: "2020-01-01", is_recurring: true }, { date: "2020-02-29", is_recurring: true }] });

    const res = await get({ startDate: "2026-12-01", endDate: "2028-03-31" });

    expect(res.send.mock.calls[0][0].body.holidays).toEqual(["2027-01-01", "2028-01-01", "2028-02-29"]);
  });

  it("follows a custom working week", async () => {
    mockOrg({ workingDays: { monday: false, tuesday: false, wednesday: false, thursday: true, friday: true, saturday: true, sunday: true } });

    const res = await get({ startDate: "2026-12-01", endDate: "2026-12-31" });

    expect(res.send.mock.calls[0][0].body.working_days).toEqual(["thursday", "friday", "saturday", "sunday"]);
  });

  it("falls back to Monday-Friday when the organization has no working-days row", async () => {
    mockOrg({ workingDays: null });

    const res = await get({ startDate: "2026-12-01", endDate: "2026-12-31" });

    expect(res.send.mock.calls[0][0].body.working_days).toEqual(["monday", "tuesday", "wednesday", "thursday", "friday"]);
  });

  it("reads the caller's own organization, through the owner id", async () => {
    mockOrg();

    await get({ startDate: "2026-12-01", endDate: "2026-12-31" });

    expect(query.mock.calls[0][1]).toEqual(["owner"]);
    const holidaySql = query.mock.calls.find(([sql]) => String(sql).includes("FROM organization_holidays"))!;
    expect(holidaySql[1]).toEqual(["org-1", "2026-12-01", "2026-12-31"]);
  });

  it.each([
    [{ startDate: "2026-12-01" }],
    [{ endDate: "2026-12-01" }],
    [{ startDate: "nope", endDate: "2026-12-01" }],
    [{ startDate: "2026-02-30", endDate: "2026-03-01" }],
    [{ startDate: "2026-12-31", endDate: "2026-12-01" }],
    [{ startDate: "2000-01-01", endDate: "2026-12-31" }],
    [{ startDate: ["2026-12-01"], endDate: "2026-12-31" }],
  ])("rejects the range %j without touching the database", async q => {
    mockOrg();

    const res = await get(q);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("answers 404 when the organization is missing", async () => {
    mockOrg({ org: false });

    const res = await get({ startDate: "2026-12-01", endDate: "2026-12-31" });

    expect(res.status).toHaveBeenCalledWith(404);
  });
});
