jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), sanitizePlainText: (s: string) => s }));
jest.mock("../services/time-off/time-off-notifications.service", () => ({
  notifyApproversOfRequest: jest.fn(),
  notifyRequesterOfDecision: jest.fn(),
  notifyMemberOnTheirBehalfForLeave: jest.fn().mockResolvedValue(undefined),
  publishTimeOffChange: jest.fn().mockResolvedValue(undefined),
  snapshotTimeOff: jest.fn().mockResolvedValue(null),
}));
jest.mock("../services/tasks/apply-task-assignee-change", () => ({
  applyTaskAssigneeChange: jest.fn(),
  publishAssigneeChanges: jest.fn(),
}));

import db from "../config/db";
import TimeOffApprovalController from "../controllers/schedule-v2/time-off-approval-controller";

const query = db.query as jest.Mock;
const connect = (db as unknown as { connect: jest.Mock }).connect;

const admin = { id: "admin-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: true };
const lead = { id: "lead-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: false };
const member = { id: "member-user", owner_id: "owner-user", team_id: "team-1", owner: false, is_admin: false };
let currentUser = admin;

const TASK = "11111111-1111-4111-8111-111111111111";
const clientQueries: string[] = [];

beforeEach(() => {
  query.mockReset();
  connect.mockReset();
  clientQueries.length = 0;
  query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM organizations")) return { rows: [{ id: "org-1" }] };
    if (sql.includes("AS actor_team_member_id")) {
      return {
        rows: [{ active_team: "team-1", actor_team_member_id: "actor-tm", role_name: "x", is_admin: currentUser.is_admin }],
      };
    }
    return { rows: [] };
  });
  const client = {
    query: jest.fn(async (sql: string) => {
      clientQueries.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  connect.mockResolvedValue(client);
});

const run = async (handler: keyof typeof TimeOffApprovalController, user: typeof admin, body: unknown = {}) => {
  currentUser = user;
  const res: { statusCode: number; payload?: any; status: (c: number) => any; send: (p: any) => any } = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.payload = payload; return this; },
  };
  await (TimeOffApprovalController[handler] as any)({ user, params: { id: "leave-1" }, body, query: {} }, res);
  return res;
};

describe("time-off approval endpoints: who may call them", () => {
  it.each(["getPendingCount", "getConflicts", "getAffectedTasks", "getCancelPreview", "approve", "reject", "resolve"] as const)(
    "%s is refused for a team lead and a member",
    async handler => {
      for (const user of [lead, member]) {
        const res = await run(handler, user, { note: "n", resolutions: [] });
        expect(res.statusCode).toBe(403);
      }
      // nothing was changed or even opened
      expect(connect).not.toHaveBeenCalled();
    }
  );
});

describe("approve / resolve payload validation", () => {
  const cases: Array<[string, unknown]> = [
    ["a note over 500 characters", { note: "x".repeat(501) }],
    ["resolutions that are not an array", { resolutions: "keep" }],
    ["a resolution without a valid task id", { resolutions: [{ task_id: "nope", action: "keep" }] }],
    ["an unknown action", { resolutions: [{ task_id: TASK, action: "delete_it" }] }],
    ["a reassign without a member", { resolutions: [{ task_id: TASK, action: "reassign" }] }],
    ["more than 500 resolutions", { resolutions: Array.from({ length: 501 }, () => ({ task_id: TASK, action: "keep" })) }],
  ];

  it.each(cases)("approve answers 400 for %s, before anything is opened", async (_name, body) => {
    const res = await run("approve", admin, body);
    expect(res.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("resolve validates the same way", async () => {
    const res = await run("resolve", admin, { resolutions: [{ task_id: TASK, action: "teleport" }] });
    expect(res.statusCode).toBe(400);
  });
});

describe("reject", () => {
  it("requires a note, at most 500 characters", async () => {
    expect((await run("reject", admin, {})).statusCode).toBe(400);
    expect((await run("reject", admin, { note: "   " })).statusCode).toBe(400);
    expect((await run("reject", admin, { note: "x".repeat(501) })).statusCode).toBe(400);
  });
});

describe("approve is transactional", () => {
  it("rolls back and releases the connection when the leave is not pending", async () => {
    // loadLeave returns a row, but already approved
    const client = {
      query: jest.fn(async (sql: string) => {
        clientQueries.push(sql.trim().split(/\s+/)[0]);
        if (sql.includes("FROM member_time_off l")) {
          return {
            rows: [{
              id: "leave-1", team_member_id: "tm", organization_id: "org-1", status: "approved",
              is_full_day: true, hours_off: null, requested_by: "u", revision: "r1", start_date: "2026-12-23", end_date: "2026-12-23",
            }],
          };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    connect.mockResolvedValue(client);

    const res = await run("approve", admin, { revision: "r1", resolutions: [] });

    expect(res.statusCode).toBe(409);
    expect(clientQueries[0]).toBe("BEGIN");
    expect(clientQueries).toContain("COMMIT");
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(clientQueries.some(sql => sql.startsWith("UPDATE"))).toBe(false);
  });
});

describe("approve is bound to the reviewed revision", () => {
  const pendingClient = () => ({
    query: jest.fn(async (sql: string) => {
      clientQueries.push(sql.trim().split(/\s+/)[0]);
      if (sql.includes("FROM member_time_off l")) {
        return {
          rows: [{
            id: "leave-1", team_member_id: "tm", organization_id: "org-1", status: "pending",
            is_full_day: true, hours_off: null, requested_by: "u", revision: "r2",
            start_date: "2026-12-23", end_date: "2026-12-24",
          }],
        };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  });

  it("requires a revision", async () => {
    const res = await run("approve", admin, { resolutions: [] });
    expect(res.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("answers 409 and approves nothing when the request was edited after the approver opened it", async () => {
    connect.mockResolvedValue(pendingClient());

    const res = await run("approve", admin, { revision: "r1", resolutions: [] });

    expect(res.statusCode).toBe(409);
    expect(clientQueries.some(sql => sql.startsWith("UPDATE"))).toBe(false);
  });
});

describe("conflicts list", () => {
  it("has no row limit and only reads leave with an undecided open task", async () => {
    await run("getConflicts", admin);
    const sql = String(query.mock.calls.find(call => String(call[0]).includes("FROM member_time_off l"))![0]);
    expect(sql).not.toMatch(/\bLIMIT\b/);
    expect(sql).toMatch(/AND EXISTS/);
    expect(sql).toMatch(/NOT EXISTS[\s\S]*time_off_task_resolutions/);
  });
});
