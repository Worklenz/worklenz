jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), sanitizePlainText: (s: string) => s }));
jest.mock("../shared/io", () => ({ IO: { emitToRoom: jest.fn() } }));
jest.mock("../services/notifications/notifications.service", () => ({
  NotificationsService: { createNotification: jest.fn().mockResolvedValue(undefined) },
}));

import db from "../config/db";
import { IO } from "../shared/io";
import { SocketEvents } from "../socket.io/events";
import { NotificationsService } from "../services/notifications/notifications.service";
import {
  notifyMemberOnTheirBehalf,
  publishTimeOffChange,
} from "../services/time-off/time-off-notifications.service";

const query = db.query as jest.Mock;
const emit = IO.emitToRoom as jest.Mock;
const create = NotificationsService.createNotification as jest.Mock;

const snapshot = {
  id: "l1",
  team_member_id: "tm1",
  organization_id: "org",
  start_date: "2026-03-02",
  end_date: "2026-03-03",
  status: "approved",
  requested_by: "u-member",
  member_user_id: "u-member",
};

beforeEach(() => jest.clearAllMocks());

describe("publishTimeOffChange", () => {
  it("tells the member, the requester and every approver once, with a small payload", async () => {
    query.mockResolvedValueOnce({ rows: [snapshot] }); // snapshot
    query.mockResolvedValueOnce({ rows: [{ user_id: "u-admin" }, { user_id: "u-owner" }] }); // approvers
    await publishTimeOffChange({ kind: "decided", timeOffId: "l1" });

    const rooms = emit.mock.calls.map(call => call[0]).sort();
    expect(rooms).toEqual(["user:u-admin", "user:u-member", "user:u-owner"]);
    expect(emit.mock.calls[0][1]).toBe(SocketEvents.TIME_OFF_DECIDED);
    expect(emit.mock.calls[0][2]).toEqual({
      time_off_id: "l1",
      team_member_id: "tm1",
      start_date: "2026-03-02",
      end_date: "2026-03-03",
      status: "approved",
    });
  });

  it("uses the requested event for a new request and a given snapshot for a deleted leave", async () => {
    query.mockResolvedValueOnce({ rows: [{ user_id: "u-admin" }] });
    await publishTimeOffChange({ kind: "requested", timeOffId: "l1", snapshot: { ...snapshot, status: "cancelled" } });
    expect(query).toHaveBeenCalledTimes(1); // no snapshot lookup
    expect(emit.mock.calls[0][1]).toBe(SocketEvents.TIME_OFF_REQUESTED);
    expect(emit.mock.calls[0][2].status).toBe("cancelled");
  });

  it("never throws", async () => {
    query.mockRejectedValueOnce(new Error("db down"));
    await expect(publishTimeOffChange({ kind: "decided", timeOffId: "l1" })).resolves.toBeUndefined();
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("notifyMemberOnTheirBehalf", () => {
  const base = { teamId: "t", startDate: "2026-03-02", endDate: "2026-03-03", actorName: "Ada" };

  it("tells a member their leave was added or cancelled by someone else", async () => {
    await notifyMemberOnTheirBehalf({ ...base, memberUserId: "u-member", actorUserId: "u-admin", kind: "created" });
    await notifyMemberOnTheirBehalf({ ...base, memberUserId: "u-member", actorUserId: "u-admin", kind: "cancelled" });
    expect(create.mock.calls.map(c => c[0].notificationTypeKey)).toEqual(["TIME_OFF_CREATED_FOR_YOU", "TIME_OFF_CANCELLED"]);
    expect(create.mock.calls[0][0]).toMatchObject({ userId: "u-member", messageKey: "timeOffCreatedForYou" });
  });

  it("stays quiet when the actor is the member or the member has no user", async () => {
    await notifyMemberOnTheirBehalf({ ...base, memberUserId: "u1", actorUserId: "u1", kind: "created" });
    await notifyMemberOnTheirBehalf({ ...base, memberUserId: null, actorUserId: "u1", kind: "cancelled" });
    expect(create).not.toHaveBeenCalled();
  });
});
