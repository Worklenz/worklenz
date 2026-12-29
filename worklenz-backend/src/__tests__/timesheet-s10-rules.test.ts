import { IEmailTemplateType } from "../interfaces/email-template-type";
import FileConstants from "../shared/file-constants";
import {
  appUrl,
  approverWeekPath,
  emailKindFor,
  formatHours,
  formatWeekRange,
  isEmailAllowed,
  memberWeekPath,
} from "../shared/timesheet-notification-content";

describe("week range", () => {
  it.each([
    ["2026-11-14", "Sat 14 Nov – Fri 20 Nov 2026"],
    ["2026-11-16", "Mon 16 Nov – Sun 22 Nov 2026"],
    ["2026-12-26", "Sat 26 Dec 2026 – Fri 1 Jan 2027"],
  ])("%s", (weekStart, expected) => {
    expect(formatWeekRange(weekStart)).toBe(expected);
  });

  it("writes hours with at most two decimals", () => {
    expect([formatHours(32 * 3600), formatHours(37.5 * 3600), formatHours(100)]).toEqual(["32", "37.5", "0.03"]);
  });
});

describe("links", () => {
  it("sends the member to their week and an approver to the drawer", () => {
    expect(memberWeekPath("2026-11-14")).toBe("/worklenz/home/my-timesheet?week=2026-11-14");
    expect(approverWeekPath("2026-11-14", "ts-1")).toBe("/worklenz/home/my-timesheet?tab=approvals&week=2026-11-14&open=ts-1");
  });

  it("makes an absolute email link from FRONTEND_URL", () => {
    expect(appUrl("/a", "https://app.example.com/")).toBe("https://app.example.com/a");
    expect(appUrl("/a", "app.example.com")).toBe("https://app.example.com/a");
    expect(appUrl("/a", "http://localhost:5000")).toBe("http://localhost:5000/a");
  });
});

describe("which events email", () => {
  it.each([
    ["submitted", "submitted"],
    ["resubmitted", "submitted"],
    ["approved", "approved"],
    ["rejected", "rejected"],
    ["reopened", "reopened"],
    ["reminded", "reminder"],
    ["auto_approved", null],
    ["recalled", null],
  ] as const)("%s", (event, kind) => {
    expect(emailKindFor(event)).toBe(kind);
  });
});

describe("email gating", () => {
  const base = { orgEmailEnabled: true, emailOnApprove: true, approvalEmailsMuted: false, reminderEmailsMuted: false };
  const kinds = ["submitted", "approved", "rejected", "reopened", "reminder"] as const;
  const allowed = (overrides: Partial<typeof base>) => kinds.filter(kind => isEmailAllowed({ ...base, ...overrides, kind }));

  it("follows the org switch, the member's mutes and email_on_approve", () => {
    expect(allowed({})).toEqual([...kinds]);
    expect(allowed({ orgEmailEnabled: false })).toEqual([]);
    expect(allowed({ emailOnApprove: false })).toEqual(["submitted", "rejected", "reopened", "reminder"]);
    expect(allowed({ approvalEmailsMuted: true })).toEqual(["rejected", "reminder"]);
    expect(allowed({ reminderEmailsMuted: true })).toEqual(["submitted", "approved", "rejected", "reopened"]);
    expect(allowed({ approvalEmailsMuted: true, reminderEmailsMuted: true })).toEqual(["rejected"]);
  });
});

describe("email templates", () => {
  const data = {
    recipientName: "Lee Lead",
    memberName: "Mia <Member>",
    actorName: "Ana Approver",
    range: "Sat 14 Nov – Fri 20 Nov 2026",
    url: "https://app.example.com/worklenz/home/my-timesheet?week=2026-11-14",
    settingsUrl: "https://app.example.com/worklenz/settings/notifications",
  };
  const render = (type: IEmailTemplateType, extra: object = {}) =>
    (FileConstants.getEmailTemplate(type) as (locals: object) => string)({ ...data, ...extra });

  it.each([
    ["submitted, full week", IEmailTemplateType.TimesheetSubmitted, { shortHours: null, note: null }],
    ["submitted, short week", IEmailTemplateType.TimesheetSubmitted, { shortHours: { reported: "32", required: "40" }, note: "Sick <Tuesday>" }],
    ["approved", IEmailTemplateType.TimesheetApproved, {}],
    ["rejected", IEmailTemplateType.TimesheetRejected, { reason: "Friday is <missing>" }],
    ["reopened for the member", IEmailTemplateType.TimesheetReopened, { forMember: true, reason: "Wrong project" }],
    ["reopened for an approver", IEmailTemplateType.TimesheetReopened, { forMember: false, reason: "Wrong project" }],
    ["reminder", IEmailTemplateType.TimesheetReminder, {}],
  ])("renders %s", (_label, type, extra) => {
    const html = render(type as IEmailTemplateType, extra as object);
    expect(html).toContain(`href="${data.url.replace(/&/g, "&amp;")}"`);
    expect(html).not.toMatch(/<(Member|Tuesday|missing)>/);
    expect(html).toMatchSnapshot();
  });
});
