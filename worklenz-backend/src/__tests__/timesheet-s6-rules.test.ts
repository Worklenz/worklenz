import { getDecisionConflict, getReopenBlock, getSubmitDue, missingSeconds } from "../shared/timesheet-approval-rules";

describe("decision conflicts", () => {
  const check = (status: "open" | "submitted" | "approved" | "rejected", expectedVersion: number, allowed = ["submitted"] as const) =>
    getDecisionConflict({ status, version: 3, expectedVersion, allowed });

  it("allows the current version in an allowed state", () => expect(check("submitted", 3)).toBeNull());

  it("a caller behind a decision is told ALREADY_DECIDED, otherwise STALE_VERSION", () => {
    expect(check("approved", 2)).toBe("ALREADY_DECIDED");
    expect(check("rejected", 2)).toBe("ALREADY_DECIDED");
    expect(check("submitted", 2)).toBe("STALE_VERSION");
    expect(check("open", 2)).toBe("STALE_VERSION");
  });

  it("the current version in the wrong state", () => {
    expect(check("approved", 3)).toBe("ALREADY_DECIDED");
    expect(check("open", 3)).toBe("INVALID_STATE");
  });
});

describe("who may reopen", () => {
  const base = { isSelf: false, autoApproved: false, canApprove: true, isAdmin: false, inBackWindow: true };

  it.each([
    ["a lead inside the window", {}, null],
    ["a lead outside it", { inBackWindow: false }, "REOPEN_WINDOW_CLOSED"],
    ["an admin at any age", { isAdmin: true, inBackWindow: false }, null],
    ["someone who cannot approve", { canApprove: false, isAdmin: true }, "NOT_APPROVER"],
    ["the person, auto-approved", { isSelf: true, autoApproved: true, canApprove: false, inBackWindow: false }, null],
    ["the person, approved by someone", { isSelf: true, isAdmin: true }, "SELF_APPROVAL"],
  ])("%s", (_name, over, expected) => expect(getReopenBlock({ ...base, ...over })).toBe(expected));
});

describe("numbers and deadline", () => {
  it("missing seconds never go below zero", () => {
    expect(missingSeconds(100, 40)).toBe(60);
    expect(missingSeconds(40, 100)).toBe(0);
  });

  it("the default offset is 23:59 on the week's last day, in the member's timezone", () => {
    const periodEnd = new Date("2026-12-18T18:30:00Z"); // 19 Dec 00:00 in Colombo
    expect(getSubmitDue(periodEnd, "Asia/Colombo", -1).format()).toBe("2026-12-18T23:59:00+05:30");
  });
});
