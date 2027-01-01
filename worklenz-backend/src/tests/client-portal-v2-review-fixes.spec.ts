const mockTxQuery = jest.fn();
const mockRelease = jest.fn();

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/email", () => ({ __esModule: true, sendEmail: jest.fn(), sendEmailEnhanced: jest.fn(), EmailRequest: jest.fn() }));
jest.mock("../cron_jobs/helpers", () => ({ __esModule: true, getClientPortalBaseUrl: () => "https://portal.test" }));
jest.mock("../services/client-portal-v2/notify.service", () => ({
  __esModule: true,
  notifyStaff: jest.fn(),
  notifyStaffDiscussion: jest.fn(),
  notifyClientUsers: jest.fn(async () => undefined),
  getStaffRecipients: jest.fn(async () => []),
}));
jest.mock("../services/client-portal-v2/project-core", () => ({
  __esModule: true,
  getProjectRef: jest.fn(async () => ({ id: "project-1", name: "Site", clientId: "client-1", clientName: "Brandbase" })),
}));

import db from "../config/db";
import { resubmitApproval, sendApproval } from "../services/client-portal-v2/approvals.service";
import { notifyClientUsers } from "../services/client-portal-v2/notify.service";
import { removeClientUser, deactivateClientUser, updateClientUser } from "../services/client-portal-v2/users.service";
import { IO } from "../shared/io";
import { clientPortalSessionRoomName } from "../socket.io/client-portal-room";
import { createQueryResult } from "./utils/db-mock";

const mockedConnect = (db.pool as any).connect as jest.Mock;
const mockedQuery = db.query as jest.Mock;
const mockedNotify = notifyClientUsers as jest.Mock;

type Handler = [RegExp, any];
const stub = (handlers: Handler[]) =>
  mockTxQuery.mockImplementation(async (sql: string) => {
    const match = handlers.find(([pattern]) => pattern.test(String(sql)));
    if (!match) return createQueryResult([]);
    return typeof match[1] === "function" ? match[1]() : match[1];
  });
const ran = (pattern: RegExp) => mockTxQuery.mock.calls.some(([sql]) => pattern.test(String(sql)));

const TEAM = "team-1";
const staff = { side: "internal" as const, name: "Kasun F.", userId: "user-1" };

beforeEach(() => {
  mockTxQuery.mockReset();
  mockedNotify.mockClear();
  mockedConnect.mockReset();
  mockedConnect.mockResolvedValue({ query: mockTxQuery, release: mockRelease });
  mockedQuery.mockReset();
  mockedQuery.mockResolvedValue(createQueryResult([]));
});

describe("approval notifications wait for the commit", () => {
  const draft = {
    id: "ap1", ref_no: "AP-000001", client_id: "client-1", project_id: "project-1", title: "Approve", status: "draft",
    revision: 1, linked_type: "freeform", item_name: "Thing", approver_name: "Alex", approver_ids: ["alex"], due_date: null, client_name: "Brandbase",
  };
  const arrange = (granted: boolean) =>
    stub([
      [/FOR UPDATE OF a/, createQueryResult([draft])],
      [/FROM \(.*\) u\s+WHERE u\.id = ANY/s, createQueryResult([{ id: "alex", name: "Alex" }])],
      [/INSERT INTO client_contact_project_access/, createQueryResult(granted ? [{ client_contact_id: "alex" }] : [])],
    ]);

  it("sends the approver notification only after COMMIT", async () => {
    arrange(false);
    await sendApproval({ teamId: TEAM, approvalId: "ap1", actor: staff }).catch(() => undefined);

    const commit = mockTxQuery.mock.calls.findIndex(([sql]) => /^COMMIT$/.test(String(sql)));
    expect(commit).toBeGreaterThan(-1);
    expect(mockedNotify).toHaveBeenCalledTimes(1);
    expect(mockTxQuery.mock.invocationCallOrder[commit]).toBeLessThan(mockedNotify.mock.invocationCallOrder[0]);
  });

  it("sends nothing when the transaction rolls back", async () => {
    stub([[/FOR UPDATE OF a/, createQueryResult([{ ...draft, status: "awaiting" }])]]);
    await expect(sendApproval({ teamId: TEAM, approvalId: "ap1", actor: staff })).rejects.toMatchObject({ code: "NOT_A_DRAFT" });
    expect(ran(/^ROLLBACK$/)).toBe(true);
    expect(mockedNotify).not.toHaveBeenCalled();
  });

  it("audits the access it newly grants to a named approver, and skips people who can already open the project", async () => {
    arrange(true);
    await sendApproval({ teamId: TEAM, approvalId: "ap1", actor: staff }).catch(() => undefined);
    const grant = mockTxQuery.mock.calls.find(([sql]) => /INSERT INTO client_contact_project_access/.test(String(sql)))!;
    // Only people who cannot already open the project are inserted (the gating chain's own predicate).
    expect(String(grant[0])).toMatch(/AND NOT \(/);
    // Only while the project still belongs to the approval's client.
    expect(String(grant[0])).toMatch(/p\.client_id = \$3/);
    const audits = mockTxQuery.mock.calls.filter(([sql]) => /INSERT INTO client_portal_audit_events/.test(String(sql)));
    expect(audits.some(([, params]) => (params as unknown[]).includes("Project access assigned"))).toBe(true);
  });
});

describe("removing or deactivating the only approver of a waiting approval", () => {
  const user = { id: "alex", name: "Alex", email: "a@b.co", client_id: "client-1", organization_name: "Brandbase", role: "member", status_key: "active", has_login: true, login_id: "login-1" };
  const waiting = { id: "ap1", ref_no: "AP-000007", revision: 2 };
  const base = (orphans: unknown[]): Handler[] => [
    // The organization row is locked first, and a write that touches no row means someone else got there first.
    [
      /FROM clients\s+WHERE id = \$1 AND team_id = \$2\s+FOR UPDATE/,
      createQueryResult([{ id: "client-1", name: "Brandbase", display_name: "Brandbase", status: "active", deleted_at: null }]),
    ],
    [/DELETE FROM client_contacts/, createQueryResult([], 1)],
    [/UPDATE client_contacts SET disabled_at/, createQueryResult([], 1)],
    [/JOIN client_contacts cc ON cc\.id = u\.id/, createQueryResult([user])],
    [/FROM client_portal_approvals a\s+JOIN client_portal_approval_approvers ap/, createQueryResult(orphans as any[])],
  ];

  it("asks staff to name another approver first", async () => {
    stub(base([waiting]));
    await expect(removeClientUser({ teamId: TEAM, userId: "alex", actor: staff })).rejects.toMatchObject({
      status: 409,
      code: "PENDING_APPROVALS",
    });
    expect(ran(/DELETE FROM client_contacts/)).toBe(false);
  });

  it("applies to deactivation too", async () => {
    stub(base([waiting]));
    await expect(deactivateClientUser({ teamId: TEAM, userId: "alex", actor: staff })).rejects.toMatchObject({ code: "PENDING_APPROVALS" });
    expect(ran(/UPDATE client_contacts SET disabled_at/)).toBe(false);
  });

  it("goes ahead when confirmed, and leaves a history line on each approval", async () => {
    stub(base([waiting]));
    await removeClientUser({ teamId: TEAM, userId: "alex", actor: staff, confirmPendingApprovals: true });
    const event = mockTxQuery.mock.calls.find(([sql]) => /INSERT INTO client_portal_approval_events/.test(String(sql)))!;
    expect(String((event[1] as unknown[])[4])).toContain("Name a new approver");
    expect(ran(/DELETE FROM client_contacts/)).toBe(true);
  });

  it("leaves a user who is not the only approver alone", async () => {
    stub(base([]));
    await removeClientUser({ teamId: TEAM, userId: "alex", actor: staff });
    expect(ran(/DELETE FROM client_contacts/)).toBe(true);
  });

  it("drops the login's link to this portal once its last company user here is gone", async () => {
    stub(base([]));
    await removeClientUser({ teamId: TEAM, userId: "alex", actor: staff });
    const link = mockTxQuery.mock.calls.find(([sql]) => /DELETE FROM client_user_organizations/.test(String(sql)))!;
    expect(String(link[0])).toMatch(/NOT EXISTS/);
    expect(link[1]).toEqual(["login-1", TEAM, "client-1"]);
  });

  it("disconnects only revoked link session sockets after COMMIT on deactivation", async () => {
    const disconnectSockets = jest.fn();
    const fakeIo = { in: jest.fn(() => ({ disconnectSockets })) } as any;
    jest.spyOn(IO, "getInstance").mockReturnValue(fakeIo);
    try {
      stub([
        ...base([]),
        [/UPDATE client_user_sessions SET revoked_at[\s\S]*RETURNING id/, createQueryResult([{ id: "link-s1" }])],
      ]);
      mockedQuery.mockResolvedValue(createQueryResult([user]));
      await deactivateClientUser({ teamId: TEAM, userId: "alex", actor: staff });
      const commitIdx = mockTxQuery.mock.calls.findIndex(([sql]) => /^COMMIT$/.test(String(sql)));
      expect(commitIdx).toBeGreaterThan(-1);
      expect(mockTxQuery.mock.invocationCallOrder[commitIdx]).toBeLessThan(fakeIo.in.mock.invocationCallOrder[0]);
      expect(fakeIo.in).toHaveBeenCalledWith(clientPortalSessionRoomName("link-s1"));
      expect(disconnectSockets).toHaveBeenCalledWith(true);
    } finally {
      jest.restoreAllMocks();
    }
  });
});

describe("demoting an admin approver to a member without project access", () => {
  const adminUser = {
    id: "alex", name: "Alex", email: "a@b.co", client_id: "client-1", organization_name: "Brandbase",
    role: "admin", can_approve: true, sees_billing: true, status_key: "active", has_login: true, login_id: "login-1",
  };
  const waiting = { id: "ap1", ref_no: "AP-000009", revision: 1 };
  const handlers = (orphans: unknown[]): Handler[] => [
    [
      /FROM clients\s+WHERE id = \$1 AND team_id = \$2\s+FOR UPDATE/,
      createQueryResult([{ id: "client-1", name: "Brandbase", display_name: "Brandbase", status: "active", deleted_at: null }]),
    ],
    [/JOIN client_contacts cc ON cc\.id = u\.id/, createQueryResult([adminUser])],
    [/COUNT\(\*\)::int AS n/, createQueryResult([{ n: 1 }])],
    [/FROM client_portal_approvals a\s+JOIN client_portal_approval_approvers ap/, createQueryResult(orphans as any[])],
  ];

  it("asks for PENDING_APPROVALS confirmation when keeping can_approve but losing automatic project access", async () => {
    stub(handlers([waiting]));
    await expect(
      updateClientUser({
        teamId: TEAM,
        userId: "alex",
        actor: staff,
        patch: { role: "member", can_approve: true },
      })
    ).rejects.toMatchObject({ status: 409, code: "PENDING_APPROVALS" });

    const orphanQuery = mockTxQuery.mock.calls.find(([sql]) => /FROM client_portal_approvals a/.test(String(sql)))!;
    expect(String(orphanQuery[0])).toContain("client_contact_project_access");
    expect(ran(/UPDATE client_contacts SET/)).toBe(false);
  });

  it("allows demotion when confirmed and records the approval history note", async () => {
    stub(handlers([waiting]));
    mockedQuery.mockResolvedValue(createQueryResult([adminUser]));
    await updateClientUser({
      teamId: TEAM,
      userId: "alex",
      actor: staff,
      patch: { role: "member", can_approve: true, confirm_pending_approvals: true },
    });
    const event = mockTxQuery.mock.calls.find(([sql]) => /INSERT INTO client_portal_approval_events/.test(String(sql)))!;
    expect(String((event[1] as unknown[])[4])).toContain("Name a new approver");
    expect(ran(/UPDATE client_contacts SET/)).toBe(true);
  });
});

describe("an account owner edits a client user", () => {
  const person = {
    id: "alex", name: "Alex", email: "a@b.co", client_id: "client-1", organization_name: "Brandbase",
    role: "member", can_approve: false, sees_billing: false, status_key: "invited", has_login: false, login_id: null,
  };
  const edit = (over: Partial<typeof person>, patch: Parameters<typeof updateClientUser>[0]["patch"], asAccountOwner = true) => {
    const user = { ...person, ...over };
    stub([
      [
        /FROM clients\s+WHERE id = \$1 AND team_id = \$2\s+FOR UPDATE/,
        createQueryResult([{ id: "client-1", name: "Brandbase", display_name: "Brandbase", status: "active", deleted_at: null }]),
      ],
      [/JOIN client_contacts cc ON cc\.id = u\.id/, createQueryResult([user])],
    ]);
    mockedQuery.mockResolvedValue(createQueryResult([user]));
    return updateClientUser({ teamId: TEAM, userId: "alex", actor: staff, asAccountOwner, patch });
  };
  const admin = { role: "admin", can_approve: true, sees_billing: true };

  it.each([
    ["make a Client Admin", {}, { role: "admin" }],
    ["change a role", {}, { role: "viewer" }],
    ["demote a Client Admin", admin, { role: "member", confirm_last_admin: true }],
    ["turn billing on", {}, { sees_billing: true }],
    ["turn billing off", { sees_billing: true }, { sees_billing: false }],
    ["let somebody approve", {}, { can_approve: true }],
    ["stop somebody approving", { can_approve: true }, { can_approve: false }],
    ["take over the email of an approver", { can_approve: true }, { email: "me@b.co" }],
    ["take over the email of an invited Client Admin", admin, { email: "me@b.co" }],
    ["take over the email of somebody who sees billing", { sees_billing: true }, { email: "me@b.co" }],
  ])("cannot %s", async (_what, over, patch) => {
    await expect(edit(over, patch)).rejects.toMatchObject({ status: 403, code: "ADMIN_ONLY" });
    expect(ran(/UPDATE client_contacts SET/)).toBe(false);
  });

  it("can save the other details when the form sends the role and billing as they are", async () => {
    await edit(admin, { name: "Alexa", email: "A@b.co", role: "admin", can_approve: true, sees_billing: true });
    expect(ran(/UPDATE client_contacts SET/)).toBe(true);
  });

  it("can correct the email of somebody who neither approves nor sees billing", async () => {
    await edit({}, { email: "alex@b.co", role: "member", can_approve: false, sees_billing: false });
    expect(ran(/UPDATE client_contacts SET/)).toBe(true);
  });

  it("does not limit Owners and Admins", async () => {
    await edit({}, { role: "admin" }, false);
    expect(ran(/UPDATE client_contacts SET/)).toBe(true);
  });
});

describe("resubmitApproval checks approver eligibility read-only", () => {
  const decided = {
    id: "ap1", ref_no: "AP-000010", client_id: "client-1", project_id: "project-1", title: "Approve",
    status: "changes_requested", revision: 1, linked_type: "freeform", item_name: "Thing",
    freeform_description: "v1", approver_name: "Alex", approver_ids: ["alex"], due_date: null, client_name: "Brandbase",
  };

  it("refuses with 409 APPROVER_NOT_ELIGIBLE when no named approver can decide and writes nothing", async () => {
    stub([
      [/FOR UPDATE OF a/, createQueryResult([decided])],
      [/SELECT 1\s+FROM \(/, createQueryResult([])],
    ]);
    await expect(
      resubmitApproval({ teamId: TEAM, approvalId: "ap1", actor: staff, description: "v2" })
    ).rejects.toMatchObject({ status: 409, code: "APPROVER_NOT_ELIGIBLE" });
    expect(ran(/INSERT INTO client_contact_project_access/)).toBe(false);
    expect(ran(/UPDATE client_portal_approvals/)).toBe(false);
    expect(mockedNotify).not.toHaveBeenCalled();
  });

  it("resubmits without granting project access when an eligible approver exists", async () => {
    stub([
      [/FOR UPDATE OF a/, createQueryResult([decided])],
      [/SELECT 1\s+FROM \(/, createQueryResult([{ "?column?": 1 }])],
    ]);
    const resubmitted = { ...decided, status: "awaiting", revision: 2 };
    mockedQuery.mockResolvedValue(createQueryResult([resubmitted]));
    await expect(
      resubmitApproval({ teamId: TEAM, approvalId: "ap1", actor: staff, description: "v2" })
    ).resolves.toMatchObject({ id: "ap1", status: "awaiting" });
    expect(ran(/^COMMIT$/)).toBe(true);
    expect(ran(/^ROLLBACK$/)).toBe(false);
    expect(ran(/INSERT INTO client_contact_project_access/)).toBe(false);
    expect(ran(/UPDATE client_portal_approvals/)).toBe(true);
  });
});

describe("changes to an approval and to who may approve take turns", () => {
  it("holds the client's access before locking the approval and checking its approvers", async () => {
    stub([
      [/SELECT client_id FROM client_portal_approvals/, createQueryResult([{ client_id: "client-1" }])],
      [/FOR UPDATE OF a/, createQueryResult([{ id: "ap1", client_id: "client-1", status: "changes_requested", approver_ids: ["alex"] }])],
    ]);
    await resubmitApproval({ teamId: TEAM, approvalId: "ap1", actor: staff }).catch(() => undefined);
    const at = (pattern: RegExp) => mockTxQuery.mock.calls.findIndex(([sql]) => pattern.test(String(sql)));
    const held = at(/FROM clients WHERE id = \$1 AND team_id = \$2 FOR KEY SHARE/);
    expect(held).toBeGreaterThan(-1);
    expect(at(/FOR UPDATE OF a/)).toBeGreaterThan(held);
    expect(at(/SELECT 1\s+FROM \(/)).toBeGreaterThan(at(/FOR UPDATE OF a/));
  });
});

describe("volume limits on client actions that notify staff", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const write = () => require("../services/client-portal-v2/client-write.service");
  const subject = { contactId: "alex", clientId: "client-1", teamId: TEAM, role: "admin", name: "Alex", email: "a@b.co", clientUserId: "login-1" };
  const over = (n: number) => mockedQuery.mockResolvedValue(createQueryResult([{ n }]));

  it("stops a flood of change requests", async () => {
    over(write().CLIENT_HOURLY_LIMITS.change_requests);
    await expect(write().submitChangeRequest(subject, { project_id: "p", title: "t", description: "<p>d</p>" })).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
    });
  });

  it("stops a flood of comments", async () => {
    over(write().CLIENT_HOURLY_LIMITS.comments);
    await expect(write().postClientComment(subject, { thread_id: "t", text: "<p>hi</p>" })).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
  });

  it("lets normal use through", async () => {
    over(1);
    await expect(write().postClientComment(subject, { thread_id: "t", text: "<p>hi</p>" })).rejects.not.toMatchObject({ code: "RATE_LIMITED" });
  });
});

describe("file versions: sharing shares the current version and later ones, never earlier drafts", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const write = () => require("../services/client-portal-v2/client-write.service");
  const subject = { contactId: "alex", clientId: "client-1", teamId: TEAM, role: "admin", name: "Alex", email: "a@b.co", clientUserId: "login-1" };
  const GATE = /FROM projects p\s+JOIN project_client_settings/;
  const FILE = "22222222-2222-4222-8222-222222222222";

  const arrange = (firstShared: number, current: number) =>
    mockedQuery.mockImplementation(async (sql: string) => {
      const text = String(sql);
      if (GATE.test(text)) return createQueryResult([{ id: "project-1" }]);
      if (/FROM project_files pf\s+WHERE pf\.id = \$1/.test(text)) {
        return createQueryResult([{ id: FILE, project_id: "project-1", current_version: current, first_shared_version: firstShared }]);
      }
      return createQueryResult([]);
    });

  it("answers 404 for a version from before the file was shared, like a missing one", async () => {
    arrange(3, 4);
    await expect(write().accessClientFile(subject, { fileId: FILE, version: 2, action: "download" })).rejects.toMatchObject({ status: 404 });
    await expect(write().accessClientFile(subject, { fileId: FILE, version: 1, action: "download" })).rejects.toMatchObject({ status: 404 });
  });

  /** Whether the call got past the version gate to the stored-object lookup (resolveVersionObject). */
  const reachedStorage = () => mockedQuery.mock.calls.some(([sql]) => /SELECT id, name, type, project_id, team_id, current_version/.test(String(sql)));

  it("serves the version that was current when it was shared, and later ones", async () => {
    for (const version of [3, 4]) {
      mockedQuery.mockReset();
      arrange(3, 4);
      await write().accessClientFile(subject, { fileId: FILE, version, action: "download" }).catch(() => undefined);
      expect(reachedStorage()).toBe(true);
    }
  });

  it("starts at version 1 for a file that was never given a first shared version", async () => {
    arrange(1, 2);
    await write().accessClientFile(subject, { fileId: FILE, version: 1, action: "download" }).catch(() => undefined);
    expect(reachedStorage()).toBe(true);
  });

  it("never reaches storage for a version before the first shared one", async () => {
    arrange(3, 4);
    await write().accessClientFile(subject, { fileId: FILE, version: 2, action: "download" }).catch(() => undefined);
    expect(reachedStorage()).toBe(false);
  });
});

describe("change requests belong to their requester (and Client Admins)", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const read = () => require("../services/client-portal-v2/client-read.service");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const write = () => require("../services/client-portal-v2/client-write.service");
  const member = { contactId: "taylor", clientId: "client-1", teamId: TEAM, role: "member", name: "Taylor", email: "t@b.co", clientUserId: "login-2" };

  it("lists only the member's own requests: the predicate and the contact and role are in the query", async () => {
    mockedQuery.mockImplementation(async (sql: string) =>
      /FROM projects p\s+JOIN project_client_settings/.test(String(sql)) ? createQueryResult([{ id: "project-1" }]) : createQueryResult([])
    );
    await read().listClientChangeRequests({ query: mockedQuery }, member);
    const list = mockedQuery.mock.calls.find(([sql]) => /FROM client_portal_change_requests r\s+JOIN projects p/.test(String(sql)))!;
    expect(String(list[0])).toMatch(/r\.requester_contact_id = \$3::uuid OR \$4::text = 'admin'/);
    expect(list[1].slice(2)).toEqual(["taylor", "member"]);
  });

  it("answers 404 when a member replies to someone else's request", async () => {
    stub([[/FROM client_portal_change_requests r JOIN projects p/, createQueryResult([
      { id: "cr1", cr_no: "CR-1", title: "t", status: "under_review", project_id: "project-1", client_id: "client-1", requester_contact_id: "jamie", project_name: "P" },
    ])],
    [/FROM projects p\s+JOIN project_client_settings/, createQueryResult([{ id: "project-1" }])]]);
    await expect(write().replyToChangeRequest(member, "cr1", "<p>hi</p>")).rejects.toMatchObject({ status: 404 });
    expect(ran(/INSERT INTO client_portal_change_request_messages/)).toBe(false);
  });

  it("lets a Client Admin reply to anyone's request", async () => {
    stub([[/FROM client_portal_change_requests r JOIN projects p/, createQueryResult([
      { id: "cr1", cr_no: "CR-1", title: "t", status: "under_review", project_id: "project-1", client_id: "client-1", requester_contact_id: "jamie", project_name: "P" },
    ])],
    [/FROM projects p\s+JOIN project_client_settings/, createQueryResult([{ id: "project-1" }])]]);
    await write().replyToChangeRequest({ ...member, role: "admin" }, "cr1", "<p>hi</p>").catch(() => undefined);
    expect(ran(/INSERT INTO client_portal_change_request_messages/)).toBe(true);
  });

  it("applies the same rule to a change request's discussion thread", async () => {
    mockedQuery.mockImplementation(async (sql: string) =>
      /FROM projects p\s+JOIN project_client_settings/.test(String(sql)) ? createQueryResult([{ id: "project-1" }]) : createQueryResult([])
    );
    await write().listClientThreads(member);
    const threads = mockedQuery.mock.calls.find(([sql]) => /FROM client_portal_threads th/.test(String(sql)))!;
    expect(String(threads[0])).toMatch(/WHEN 'change_request' THEN COALESCE\(\(cr\.requester_contact_id = \$3::uuid OR \$4::text = 'admin'\)/);
    expect(threads[1].slice(2)).toEqual(["taylor", "member", "team-1"]);
  });
});
