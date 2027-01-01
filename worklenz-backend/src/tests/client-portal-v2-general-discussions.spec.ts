const mockTxQuery = jest.fn();
const mockRelease = jest.fn();

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/email", () => ({
  __esModule: true,
  sendEmail: jest.fn(async () => undefined),
  sendEmailEnhanced: jest.fn(),
  EmailRequest: jest.fn(),
}));
jest.mock("../cron_jobs/helpers", () => ({
  __esModule: true,
  getClientPortalBaseUrl: () => "https://portal.test",
}));
jest.mock("../shared/io", () => ({
  __esModule: true,
  IO: { emit: jest.fn(), emitToRoom: jest.fn(), getInstance: () => null },
}));
jest.mock("../services/notifications/notifications.service", () => ({
  __esModule: true,
  NotificationsService: { createNotification: jest.fn(async () => undefined) },
}));

jest.mock("../shared/storage", () => ({
  __esModule: true,
  ...jest.requireActual("../shared/storage"),
  objectExists: jest.fn(),
  createPresignedUrlWithClient: jest.fn(),
}));

import { presignRateLimiter } from "../middlewares/project-files-presign-rate-limiter";
import portalAdminRouter from "../routes/apis/client-portal-v2-admin-router";
import db from "../config/db";
import PortalProjectsController from "../controllers/client-portal/v2/portal-projects-controller";
import { isPortalNonAdminAllowed } from "../routes/apis/clients-api-router";
import {
  buildThreadAccessSql,
  discussionLinkForStaff,
  resolveDiscussionScope,
  systemDiscussionScope,
  type DiscussionScope,
} from "../services/client-portal-v2/discussion-access";
import {
  getContextOptions,
  getThread,
  listThreads,
  postStaffMessage,
  startThread,
} from "../services/client-portal-v2/discussions.service";
import { listClientNotifications } from "../services/client-portal-v2/client-notifications.service";
import { listClientThreads, postClientComment } from "../services/client-portal-v2/client-write.service";
import { notifyStaffDiscussion } from "../services/client-portal-v2/notify.service";
import { NotificationsService } from "../services/notifications/notifications.service";
import { IO } from "../shared/io";
import { createPresignedUrlWithClient, objectExists } from "../shared/storage";
import type { ClientSubject } from "../services/client-portal-v2/subject";
import { createQueryResult } from "./utils/db-mock";

const mockedQuery = db.query as jest.Mock;
const mockedConnect = (db.pool as any).connect as jest.Mock;
const mockedCreateNotification = NotificationsService.createNotification as jest.Mock;
const mockedIoEmit = IO.emit as jest.Mock;
const mockedIoEmitToRoom = IO.emitToRoom as jest.Mock;

const TEAM = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const THREAD = "44444444-4444-4444-8444-444444444444";
const FILE_ID = "55555555-5555-4555-8555-555555555555";
const USER_ADMIN = "66666666-6666-4666-8666-666666666666";
const USER_MEMBER = "77777777-7777-4777-8777-777777777777";
const TM_MEMBER = "88888888-8888-4888-8888-888888888888";
const CONTACT = "99999999-9999-4999-8999-999999999999";

const memberScope: DiscussionScope = {
  isAdmin: false,
  isActiveMember: true,
  isGuest: false,
  teamId: TEAM,
  userId: USER_MEMBER,
  teamMemberId: TM_MEMBER,
  kind: "member",
};

const adminScope = systemDiscussionScope(TEAM, USER_ADMIN);
const actor = { side: "internal" as const, name: "Sam Staff", userId: USER_ADMIN };

const clientSubject = (overrides: Partial<ClientSubject> = {}): ClientSubject => ({
  contactId: CONTACT,
  clientId: CLIENT,
  teamId: TEAM,
  role: "member",
  name: "Casey Client",
  email: "casey@example.com",
  clientUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  canApprove: false,
  seesBilling: false,
  ...overrides,
});

beforeEach(() => {
  mockedQuery.mockReset();
  mockTxQuery.mockReset();
  mockRelease.mockReset();
  mockedCreateNotification.mockClear();
  mockedIoEmit.mockClear();
  mockedIoEmitToRoom.mockClear();
  mockedConnect.mockReset();
  mockedConnect.mockResolvedValue({ query: mockTxQuery, release: mockRelease });
  mockedQuery.mockResolvedValue(createQueryResult([]));
  mockTxQuery.mockResolvedValue(createQueryResult([]));
});

describe("non-admin /portal route allow list", () => {
  it.each([
    ["GET", `/v2/projects/${PROJECT}/access`],
    ["GET", "/v2/threads"],
    ["GET", "/v2/threads/"],
    ["POST", "/v2/threads"],
    ["GET", `/v2/threads/${THREAD}`],
    ["POST", `/v2/threads/${THREAD}/messages`],
    ["POST", `/v2/threads/messages/${FILE_ID}/reactions`],
    ["POST", `/v2/threads/${THREAD}/done`],
    ["GET", `/v2/projects/${PROJECT}/thread-options`],
    ["GET", `/v2/discussion-clients/${CLIENT}/thread-options`],
    ["GET", "/v2/discussion-targets"],
    ["POST", `/v2/projects/${PROJECT}/files/presign`],
    ["POST", `/v2/projects/${PROJECT}/files/confirm`],
    ["GET", `/v2/files/${FILE_ID}/download`],
  ])("allows %s %s", (method, path) => {
    expect(isPortalNonAdminAllowed(method, path)).toBe(true);
  });

  it.each([
    ["DELETE", `/v2/threads/${THREAD}`],
    ["PUT", `/v2/threads/${THREAD}`],
    ["POST", `/v2/threads/messages/${FILE_ID}/done`],
    ["GET", `/v2/threads/${THREAD}/extra`],
    ["GET", `/v2/projects/${PROJECT}/files`],
    ["PUT", `/v2/files/${FILE_ID}`],
    ["GET", `/v2/files/${FILE_ID}/versions`],
    ["POST", `/v2/files/${FILE_ID}/versions/presign`],
    ["PUT", `/v2/projects/${PROJECT}/portal`],
    ["POST", `/v2/projects/${PROJECT}/access`],
    ["DELETE", `/v2/projects/${PROJECT}/access/${CONTACT}`],
    ["GET", "/v2/approvals"],
    ["GET", "/v2/change-requests"],
    ["GET", "/v2/board"],
    ["GET", "/v2/inbox"],
    ["GET", "/v2/audit"],
    ["GET", "/v2/settings"],
    ["GET", "/v2/counts"],
    ["GET", "/v2/overview"],
    ["GET", "/v2/preview/users"],
    ["GET", "/v2/discussion-clients"],
    ["POST", "/v2/discussion-targets"],
    ["GET", "/clients"],
    ["GET", "/projects"],
  ])("keeps %s %s Owner/Admin only", (method, path) => {
    expect(isPortalNonAdminAllowed(method, path)).toBe(false);
  });
});

it("limits how often one person can ask for upload links, as on the project files page", () => {
  for (const path of ["/projects/:projectId/files/presign", "/files/:fileId/versions/presign"]) {
    const route = (portalAdminRouter as any).stack.find((layer: any) => layer.route?.path === path)?.route;
    expect(route.stack[0].handle).toBe(presignRateLimiter);
  }
});

describe("resolveDiscussionScope and buildThreadAccessSql", () => {
  it("distinguishes Owner/Admin from Team Lead, regular member, and guest", async () => {
    mockedQuery.mockResolvedValueOnce(
      createQueryResult([
        { team_member_id: TM_MEMBER, is_active: true, is_guest: false, is_owner: false, role_name: "Team Lead", is_team_owner: false },
      ])
    );
    const lead = await resolveDiscussionScope(db, TEAM, USER_MEMBER);
    expect(lead).toMatchObject({ isAdmin: false, isActiveMember: true, isGuest: false, kind: "member" });

    mockedQuery.mockResolvedValueOnce(
      createQueryResult([
        { team_member_id: TM_MEMBER, is_active: true, is_guest: true, is_owner: false, role_name: "Member", is_team_owner: false },
      ])
    );
    const guest = await resolveDiscussionScope(db, TEAM, USER_MEMBER);
    expect(guest).toMatchObject({ isAdmin: false, isGuest: true, teamMemberId: null });

    mockedQuery.mockResolvedValueOnce(
      createQueryResult([
        { team_member_id: TM_MEMBER, is_active: true, is_guest: false, is_owner: false, role_name: "Admin", is_team_owner: false },
      ])
    );
    const admin = await resolveDiscussionScope(db, TEAM, USER_ADMIN);
    expect(admin).toMatchObject({ isAdmin: true, isActiveMember: true, isGuest: false, kind: "admin" });
  });

  it("produces unscoped TRUE for admin, FALSE for guest, and project/owner/assignee SQL for members", () => {
    const adminParams: unknown[] = [TEAM, USER_ADMIN];
    expect(buildThreadAccessSql(adminScope, adminParams)).toBe("TRUE");
    expect(adminParams).toHaveLength(2);

    const guestScope: DiscussionScope = { ...memberScope, isGuest: true, isActiveMember: false, teamMemberId: null };
    expect(buildThreadAccessSql(guestScope, [])).toBe("FALSE");

    const memberParams: unknown[] = [TEAM, USER_MEMBER];
    const sql = buildThreadAccessSql(memberScope, memberParams);
    // The account owner opens every kind of thread of their client.
    expect(sql).not.toContain("th.context_type = 'client'");
    expect(sql).toContain("c.account_owner_id = $3::uuid");
    expect(sql).toContain("th.context_type IN ('project', 'task', 'file')");
    expect(sql).toContain("p.client_id IS NOT DISTINCT FROM th.client_id");
    expect(sql).toContain("restrict_tasks_to_assignee");
    expect(sql).toContain("tasks_assignees");
    expect(sql).not.toContain("'approval'");
    expect(sql).not.toContain("'change_request'");
    expect(memberParams).toEqual([TEAM, USER_MEMBER, TM_MEMBER, USER_MEMBER]);
  });
});

describe("member restrictions on discussions", () => {
  it("returns 404 when a member tries to open or start an approval or change request thread", async () => {
    mockedQuery.mockResolvedValueOnce(createQueryResult([]));
    await expect(getThread(db, memberScope, THREAD)).rejects.toMatchObject({ status: 404 });

    await expect(
      startThread({
        scope: memberScope,
        actor: { ...actor, userId: USER_MEMBER },
        body: { project_id: PROJECT, context: { type: "approval", ref_id: FILE_ID }, message: "Hi" },
      })
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      startThread({
        scope: memberScope,
        actor: { ...actor, userId: USER_MEMBER },
        body: { project_id: PROJECT, context: { type: "change_request", ref_id: FILE_ID }, message: "Hi" },
      })
    ).rejects.toMatchObject({ status: 404 });
  });

  it("returns empty approvals array in thread-options for a non-admin project member", async () => {
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/FROM projects p\s+WHERE/.test(sql)) return createQueryResult([{ "?column?": 1 }]);
      if (/FROM projects p\s+LEFT JOIN clients c/.test(sql)) return createQueryResult([{ id: PROJECT, name: "Web", client_id: CLIENT, client_name: "Alpha" }]);
      if (/restrict_on/.test(sql)) return createQueryResult([{ restrict_on: false, team_member_id: TM_MEMBER }]);
      if (/FROM client_portal_approvals/.test(sql)) throw new Error("approvals should not be queried for non-admin");
      return createQueryResult([]);
    });

    const options = await getContextOptions(db, memberScope, PROJECT);
    expect(options.approvals).toEqual([]);
  });

  it("lists General threads with null project_id, null project_name, and false flags", async () => {
    mockedQuery.mockResolvedValueOnce(
      createQueryResult([
        {
          id: THREAD,
          ref_no: "DS-000001",
          client_id: CLIENT,
          project_id: null,
          project_name: null,
          organization_name: "Alpha Ltd",
          context_type: "client",
          context_ref: null,
          context_label: "General",
          hidden_from_client: true,
          client_changed: true,
          unread: false,
          last_text: "<p>Hello</p>",
          last_visibility: "client",
          last_at: "2026-01-01T00:00:00Z",
          last_attachment_count: 0,
          created_at: "2026-01-01T00:00:00Z",
          total_count: 1,
        },
      ])
    );

    const list = await listThreads(adminScope, { client_id: CLIENT, context_type: "client" });
    expect(list.items[0]).toMatchObject({
      project_id: null,
      project_name: null,
      context: { type: "client", ref_id: null, label: "General" },
      hidden_from_client: false,
      client_changed: false,
    });
    const [sql, params] = mockedQuery.mock.calls[0];
    expect(sql).toContain("LEFT JOIN projects p ON p.id = th.project_id");
    expect(sql).toContain("th.client_id = $3");
    expect(sql).toContain("th.context_type = $4");
    expect(params).toEqual(expect.arrayContaining([CLIENT, "client"]));
  });
});

describe("downloading a message attachment", () => {
  const roles = {
    admin: { team_member_id: TM_MEMBER, is_active: true, is_guest: false, is_owner: false, role_name: "Admin", is_team_owner: false },
    member: { team_member_id: TM_MEMBER, is_active: true, is_guest: false, is_owner: false, role_name: "Member", is_team_owner: false },
    guest: { team_member_id: TM_MEMBER, is_active: true, is_guest: true, is_owner: false, role_name: "Member", is_team_owner: false },
  };
  const ATTACHED = /FROM client_portal_thread_message_attachments a/;
  const VERSION = /FROM project_file_versions/;

  const download = async (role: keyof typeof roles, options: { attached?: boolean; version?: string } = {}) => {
    (objectExists as jest.Mock).mockResolvedValue(true);
    (createPresignedUrlWithClient as jest.Mock).mockResolvedValue("https://files.test/signed");
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/FROM teams t\s+LEFT JOIN team_members tm/.test(sql)) return createQueryResult([roles[role]]);
      if (ATTACHED.test(sql)) return createQueryResult(options.attached ? [{ "?column?": 1 }] : []);
      if (VERSION.test(sql)) return createQueryResult([{ storage_key: "old" }]);
      if (/FROM project_files WHERE id = \$1/.test(sql)) {
        return createQueryResult([{ id: FILE_ID, name: "brief.pdf", type: "pdf", project_id: PROJECT, team_id: TEAM, current_version: 1 }]);
      }
      return createQueryResult([]);
    });
    const res: any = { statusCode: 200, status(code: number) { this.statusCode = code; return this; }, send(body: unknown) { this.body = body; return this; }, json(body: unknown) { this.body = body; return this; } };
    const req = { user: { id: USER_MEMBER, team_id: TEAM, name: "Sam" }, params: { fileId: FILE_ID }, query: options.version ? { version: options.version } : {} };
    await PortalProjectsController.download(req as any, res, jest.fn());
    return res;
  };
  const queryMatching = (pattern: RegExp) => mockedQuery.mock.calls.find(([sql]) => pattern.test(String(sql)));

  it("gives a member the link when a message they can read has the file", async () => {
    const res = await download("member", { attached: true });
    expect(res.statusCode).toBe(200);
    expect(res.body.body.url).toBe("https://files.test/signed");

    const [sql, params] = queryMatching(ATTACHED)!;
    expect(sql).toContain("m.visibility <> 'client_only'");
    expect(sql).toContain("m.deleted_at IS NULL");
    expect(sql).toContain("pm_da.project_id = th.project_id");
    expect(params).toEqual([TEAM, FILE_ID, TM_MEMBER, USER_MEMBER]);
  });

  it("answers 404 to a member for any other file, and makes no link", async () => {
    const res = await download("member");
    expect(res.statusCode).toBe(404);
    expect(createPresignedUrlWithClient).not.toHaveBeenCalled();
  });

  it("refuses guests", async () => {
    const res = await download("guest", { attached: true });
    expect(res.statusCode).toBe(403);
    expect(createPresignedUrlWithClient).not.toHaveBeenCalled();
  });

  it("lets an Admin open any file and version, and gives a member only the current version", async () => {
    expect((await download("admin", { version: "2" })).statusCode).toBe(200);
    expect(queryMatching(ATTACHED)).toBeUndefined();
    expect(queryMatching(VERSION)).toBeDefined();

    mockedQuery.mockClear();
    expect((await download("member", { attached: true, version: "2" })).statusCode).toBe(200);
    expect(queryMatching(VERSION)).toBeUndefined();
  });
});

describe("General conversation rules", () => {
  const generalThreadRow = {
    id: THREAD,
    ref_no: "DS-000002",
    client_id: CLIENT,
    project_id: null,
    project_name: null,
    organization_name: "Alpha Ltd",
    context_type: "client",
    context_ref: null,
    context_label: "General",
    hidden_from_client: false,
    client_changed: false,
    unread: false,
    created_at: "2026-01-01T00:00:00Z",
  };

  it("rejects attachments when starting or posting in General", async () => {
    await expect(
      startThread({
        scope: adminScope,
        actor,
        body: { organization_id: CLIENT, context: { type: "client", ref_id: null }, message: "Hi", attachment_file_ids: [FILE_ID] },
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_ATTACHMENTS" });

    mockTxQuery.mockImplementation(async (sql: string) => {
      if (/AND th\.id = \$3/.test(sql)) return createQueryResult([generalThreadRow]);
      if (/FROM clients WHERE id = \$1 AND team_id = \$2 FOR NO KEY UPDATE/.test(sql)) {
        return createQueryResult([{ deleted_at: null }]);
      }
      return createQueryResult([]);
    });

    await expect(
      postStaffMessage({
        scope: adminScope,
        actor,
        threadId: THREAD,
        body: { visibility: "client", text: "Hi", attachment_file_ids: [FILE_ID] },
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_ATTACHMENTS" });
  });

  it("allows staff to post in General even when the client has zero active portal users", async () => {
    mockTxQuery.mockImplementation(async (sql: string) => {
      if (/AND th\.id = \$3/.test(sql)) return createQueryResult([generalThreadRow]);
      if (/FROM clients WHERE id = \$1 AND team_id = \$2 FOR NO KEY UPDATE/.test(sql)) {
        return createQueryResult([{ deleted_at: null }]);
      }
      if (/INSERT INTO client_portal_thread_messages/.test(sql)) {
        return createQueryResult([{ id: "msg-1", created_at: "2026-01-02T00:00:00Z" }]);
      }
      return createQueryResult([]);
    });

    const result = await postStaffMessage({
      scope: adminScope,
      actor,
      threadId: THREAD,
      body: { visibility: "client", text: "Welcome!" },
    });
    expect(result.notified).toEqual([]);
    expect(result.message.text).toContain("Welcome!");
  });

  it("lets a client start General without a project, rejects attachments, and audits label General with null project", async () => {
    const subject = clientSubject();
    await expect(
      postClientComment(subject, {
        context: { type: "client", ref_id: null },
        text: "Hello",
        attachment_file_ids: [FILE_ID],
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_ATTACHMENTS" });

    mockedQuery.mockImplementation(async () => createQueryResult([{ n: 0 }]));
    mockTxQuery.mockImplementation(async (sql: string) => {
      if (/FROM client_portal_threads\s+WHERE organization_team_id = \$1 AND client_id = \$2 AND context_type = 'client'/.test(sql)) {
        return createQueryResult([]);
      }
      if (/INSERT INTO client_portal_threads/.test(sql)) return createQueryResult([{ id: THREAD }]);
      if (/FROM clients WHERE id = \$1 AND team_id = \$2 FOR NO KEY UPDATE/.test(sql)) {
        return createQueryResult([{ deleted_at: null, name: "Alpha Ltd" }]);
      }
      if (/AS visible/.test(sql)) return createQueryResult([{ visible: true, label: "General" }]);
      if (/INSERT INTO client_portal_thread_messages/.test(sql)) return createQueryResult([{ id: "msg-1" }]);
      if (/SELECT COALESCE\(NULLIF\(TRIM\(company_name/.test(sql)) return createQueryResult([{ name: "Alpha Ltd" }]);
      return createQueryResult([]);
    });

    const res = await postClientComment(subject, {
      context: { type: "client", ref_id: null },
      text: "Question about onboarding",
    });
    expect(res).toEqual({ thread_id: THREAD });

    const auditCall = mockTxQuery.mock.calls.find(([sql]) => /INSERT INTO client_portal_audit_events/.test(String(sql)));
    expect(auditCall).toBeDefined();
    expect(auditCall![1][2]).toBeNull(); // project_id is null
    expect(auditCall![1][10]).toBe(THREAD); // target_id
    expect(auditCall![1][11]).toBe("General"); // target_label is 'General'
  });

  it("includes General for a client with zero projects and excludes it when project_id filter is provided", async () => {
    const subject = clientSubject();
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/FROM projects p\s+JOIN project_client_settings/.test(sql)) return createQueryResult([]);
      if (/FROM client_portal_threads th/.test(sql)) {
        return createQueryResult([
          { id: THREAD, ref_no: "DS-000002", project_id: null, project_name: null, context_type: "client", context_ref_id: null, context_label: "General", unread: true },
        ]);
      }
      return createQueryResult([]);
    });

    const allThreads = await listClientThreads(subject);
    expect(allThreads).toHaveLength(1);
    expect(allThreads[0]).toMatchObject({ project_id: null, project_name: null, context: { type: "client", label: "General", ref_id: null } });

    const filtered = await listClientThreads(subject, PROJECT);
    expect(filtered).toEqual([]);
  });

  it("returns General discussion notifications even when the client has zero projects", async () => {
    const subject = clientSubject();
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/FROM projects p\s+JOIN project_client_settings/.test(sql)) return createQueryResult([]);
      if (/SELECT n\.id, n\.type/.test(sql)) {
        return createQueryResult([
          { id: "n-1", type: "discussion", reference_id: THREAD, title: "New message", message: "Hi", created_at: "2026-01-01T00:00:00Z", project_id: null, is_read: false },
        ]);
      }
      if (/SELECT COUNT\(\*\)::int AS n/.test(sql)) return createQueryResult([{ n: 1 }]);
      return createQueryResult([]);
    });

    const res = await listClientNotifications(db as any, subject);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].target).toEqual({ page: "thread", projectId: null, id: THREAD });
    const listSql = String(mockedQuery.mock.calls.find(([sql]) => /SELECT n\.id, n\.type/.test(String(sql)))?.[0] ?? "");
    expect(listSql).toContain("th.context_type = 'client'");
    expect(listSql).toContain("th.client_id = $1");
  });
});

describe("discussion notification links and recipients", () => {
  it("links Owner/Admin to Client Portal and everyone else to Home > Inbox", () => {
    expect(discussionLinkForStaff(THREAD, true)).toBe(`/worklenz/client-portal/discussions/${THREAD}`);
    expect(discussionLinkForStaff(THREAD, false)).toBe(`/worklenz/home/inbox?thread=${THREAD}`);
  });

  it("sends one notification per recipient with the right link and emits live updates to the same sockets", async () => {
    mockedQuery.mockImplementation(async (sql: string) => {
      if (/FROM client_portal_threads th/.test(sql)) {
        return createQueryResult([
          { user_id: USER_ADMIN, name: "Admin", email: "a@example.com", socket_id: "sock-admin", team_name: "T", is_admin: true, context_type: "client", context_task_id: null },
          { user_id: USER_MEMBER, name: "Owner", email: "m@example.com", socket_id: "sock-owner", team_name: "T", is_admin: false, context_type: "client", context_task_id: null },
        ]);
      }
      return createQueryResult([]);
    });

    await notifyStaffDiscussion({
      teamId: TEAM,
      threadId: THREAD,
      title: "Casey commented in General",
      body: "Hello there",
      projectId: null,
      clientId: CLIENT,
    });

    expect(mockedCreateNotification).toHaveBeenCalledTimes(2);
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ADMIN, url: `/worklenz/client-portal/discussions/${THREAD}` })
    );
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_MEMBER, url: `/worklenz/home/inbox?thread=${THREAD}` })
    );
    expect(mockedIoEmit).toHaveBeenCalledWith("client_portal:data_updated", "sock-admin", expect.objectContaining({ referenceId: THREAD }));
    expect(mockedIoEmit).toHaveBeenCalledWith("client_portal:data_updated", "sock-owner", expect.objectContaining({ referenceId: THREAD }));
    expect(mockedIoEmitToRoom).toHaveBeenCalled();
  });
});
