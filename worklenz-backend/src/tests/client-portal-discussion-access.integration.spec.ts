import { randomUUID } from "crypto";
import { Client } from "pg";

jest.mock("../config/db", () => {
  const pool = new (jest.requireActual("pg").Pool)({ connectionString: process.env.DISCUSSION_ACCESS_TEST_DATABASE_URL });
  return { __esModule: true, default: { query: (sql: string, params?: unknown[]) => pool.query(sql, params), pool } };
});
jest.mock("../services/client-portal-v2/notify.service", () => ({
  ...jest.requireActual("../services/client-portal-v2/notify.service"),
  notifyClientUsers: jest.fn(),
  notifyStaff: jest.fn(),
  notifyStaffDiscussion: jest.fn(),
  notifyMentionedMembers: jest.fn(),
}));

import pool from "../config/db";
import { getApproval, listApprovals } from "../services/client-portal-v2/approvals.service";
import { getChangeRequest, listChangeRequests } from "../services/client-portal-v2/change-requests.service";
import { getOrganizationOverview } from "../services/client-portal-v2/organizations.service";
import { getInbox } from "../services/client-portal-v2/inbox.service";
import { canOpenDiscussionFile, resolveDiscussionScope, getDiscussionStaffRecipients } from "../services/client-portal-v2/discussion-access";
import {
  ensureThread,
  getContextOptions,
  getDiscussionTargets,
  getGeneralThreadOptions,
  getMemberMentionOptions,
  getThread,
  listThreads,
  markThreadDone,
  postStaffMessage,
  startThread,
  toggleStaffMessageReaction,
} from "../services/client-portal-v2/discussions.service";
import { listClientNotifications } from "../services/client-portal-v2/client-notifications.service";
import { listClientThreads, postClientComment } from "../services/client-portal-v2/client-write.service";
import type { ClientSubject } from "../services/client-portal-v2/subject";

// Needs a disposable database with the base schema and every migration applied, named discussion_access_test_*.
const url = process.env.DISCUSSION_ACCESS_TEST_DATABASE_URL;
const describeDatabase = url ? describe : describe.skip;

describeDatabase("discussion access and General conversations (PostgreSQL)", () => {
  const db = new Client({ connectionString: url });
  const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0];
  const id = async (sql: string, params: unknown[] = []): Promise<string> => (await one(`${sql} RETURNING id`, params)).id;

  let team: string;
  let clientA: string;
  let clientB: string;

  let adminUser: string;
  let memberUser: string;
  let nonMemberUser: string;
  let guestUser: string;
  let accountOwnerUser: string;
  let formerOwnerUser: string;
  let restrictedMemberUser: string;

  let memberTm: string;
  let guestTm: string;
  let accountOwnerTm: string;
  let formerOwnerTm: string;
  let restrictedMemberTm: string;

  let contactA: string;
  let contactB: string;
  let contactNoProjects: string;

  let project: string;
  let restrictedProject: string;
  let taskOpen: string;
  let taskAssigned: string;
  let taskUnassigned: string;
  let file: string;
  let approval: string;
  let changeRequest: string;

  let generalThreadA: string;
  let generalThreadB: string;
  let projectThread: string;
  let taskThreadOpen: string;
  let taskThreadAssigned: string;
  let taskThreadUnassigned: string;
  let fileThread: string;
  let approvalThread: string;
  let crThread: string;
  let clientChangedThread: string;

  const createUser = (name: string) =>
    id("INSERT INTO users (name, email, timezone_id) SELECT $1, $2, id FROM timezones LIMIT 1", [
      name,
      `${randomUUID()}@example.com`,
    ]);

  const createTeamMember = async (userId: string, roleName: string, isGuest = false): Promise<string> => {
    const roleRow = await one(
      "SELECT id FROM roles WHERE (team_id = $1 OR team_id IS NULL) AND LOWER(name) = LOWER($2) ORDER BY (team_id = $1) DESC LIMIT 1",
      [team, roleName]
    );
    return id(
      "INSERT INTO team_members (team_id, user_id, role_id, active, is_guest) VALUES ($1, $2, $3, TRUE, $4)",
      [team, userId, roleRow.id, isGuest]
    );
  };

  const addProjectMember = async (projectId: string, teamMemberId: string, accessKey = "MEMBER") => {
    const level = await one("SELECT id FROM project_access_levels WHERE key = $1 LIMIT 1", [accessKey]);
    const roleRow = await one("SELECT id FROM roles WHERE (team_id = $1 OR team_id IS NULL) AND LOWER(name) = 'member' LIMIT 1", [team]);
    await db.query(
      "INSERT INTO project_members (team_member_id, project_id, project_access_level_id, role_id) VALUES ($1, $2, $3, $4)",
      [teamMemberId, projectId, level.id, roleRow.id]
    );
  };

  const createContact = async (clientId: string, name: string, role: "admin" | "member" | "viewer" = "admin"): Promise<string> => {
    const login = await id(
      "INSERT INTO client_users (client_id, email, name, status) VALUES ($1, $2, $3, 'active')",
      [clientId, `${randomUUID()}@example.com`, name]
    );
    return id(
      `INSERT INTO client_contacts (team_id, client_id, name, email, role, client_user_id, activated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
      [team, clientId, name, `${randomUUID()}@example.com`, role, login]
    );
  };

  const subjectFor = (clientId: string, contactId: string, role: ClientSubject["role"] = "admin"): ClientSubject => ({
    contactId,
    clientId,
    teamId: team,
    role,
    name: "Client User",
    email: "client@example.com",
    clientUserId: null,
    canApprove: role === "admin",
    seesBilling: role === "admin",
  });

  const actorFor = (userId: string, name = "Staff") => ({ side: "internal" as const, name, userId });

  beforeAll(async () => {
    await db.connect();
    const { name } = await one("SELECT current_database() AS name");
    if (!name.startsWith("discussion_access_test_")) {
      throw new Error("Tests require a disposable discussion_access_test_* database");
    }
  });

  afterAll(async () => {
    await db.end();
    await pool.pool.end();
  });

  afterEach(() => db.query("ROLLBACK"));

  beforeEach(async () => {
    await db.query("BEGIN");

    adminUser = await createUser("Admin User");
    const org = await id("INSERT INTO organizations (organization_name, user_id) VALUES ('Test Org', $1)", [adminUser]);
    team = await id("INSERT INTO teams (name, user_id, organization_id) VALUES ('Test Team', $1, $2)", [adminUser, org]);

    await db.query("INSERT INTO roles (name, team_id, admin_role) VALUES ('Admin', $1, TRUE), ('Member', $1, FALSE)", [team]);
    memberUser = await createUser("Project Member");
    nonMemberUser = await createUser("Non Member");
    guestUser = await createUser("Guest User");
    accountOwnerUser = await createUser("Account Owner");
    formerOwnerUser = await createUser("Former Owner");
    restrictedMemberUser = await createUser("Restricted Member");

    await createTeamMember(adminUser, "Admin");
    memberTm = await createTeamMember(memberUser, "Member");
    await createTeamMember(nonMemberUser, "Member");
    guestTm = await createTeamMember(guestUser, "Member", true);
    accountOwnerTm = await createTeamMember(accountOwnerUser, "Member");
    formerOwnerTm = await createTeamMember(formerOwnerUser, "Member");
    restrictedMemberTm = await createTeamMember(restrictedMemberUser, "Member");

    clientA = await id(
      "INSERT INTO clients (name, company_name, team_id, account_owner_id) VALUES ('Client A', 'Alpha Corp', $1, $2)",
      [team, accountOwnerTm]
    );
    clientB = await id(
      "INSERT INTO clients (name, company_name, team_id, account_owner_id) VALUES ('Client B', 'Beta Corp', $1, $2)",
      [team, null]
    );

    contactA = await createContact(clientA, "Alice A", "admin");
    contactB = await createContact(clientB, "Bob B", "admin");
    contactNoProjects = await createContact(clientA, "No Projects", "member");

    project = await id(
      `INSERT INTO projects (name, key, color_code, team_id, owner_id, client_id, status_id, health_id, priority_id, restrict_tasks_to_assignee)
       SELECT 'Main Project', 'MAIN', '#1890ff', $1, $2, $3,
              (SELECT id FROM sys_project_statuses LIMIT 1),
              (SELECT id FROM sys_project_healths LIMIT 1),
              (SELECT id FROM sys_project_priorities LIMIT 1),
              FALSE`,
      [team, adminUser, clientA]
    );
    restrictedProject = await id(
      `INSERT INTO projects (name, key, color_code, team_id, owner_id, client_id, status_id, health_id, priority_id, restrict_tasks_to_assignee)
       SELECT 'Restricted Project', 'REST', '#1890ff', $1, $2, $3,
              (SELECT id FROM sys_project_statuses LIMIT 1),
              (SELECT id FROM sys_project_healths LIMIT 1),
              (SELECT id FROM sys_project_priorities LIMIT 1),
              TRUE`,
      [team, adminUser, clientA]
    );

    await db.query("INSERT INTO project_client_settings (project_id, team_id, portal_enabled) VALUES ($1, $2, TRUE)", [project, team]);
    await db.query("INSERT INTO project_client_settings (project_id, team_id, portal_enabled) VALUES ($1, $2, TRUE)", [restrictedProject, team]);

    await addProjectMember(project, memberTm);
    await addProjectMember(project, guestTm, "GUEST");
    await addProjectMember(restrictedProject, restrictedMemberTm);

    const statusOpen = await id(
      "INSERT INTO task_statuses (name, project_id, team_id, category_id) SELECT 'To do', $1, $2, id FROM sys_task_status_categories LIMIT 1",
      [project, team]
    );
    const statusRest = await id(
      "INSERT INTO task_statuses (name, project_id, team_id, category_id) SELECT 'To do', $1, $2, id FROM sys_task_status_categories LIMIT 1",
      [restrictedProject, team]
    );

    taskOpen = await id(
      "INSERT INTO tasks (name, task_no, project_id, reporter_id, status_id, priority_id) SELECT 'Open Task', 1, $1, $2, $3, id FROM task_priorities LIMIT 1",
      [project, adminUser, statusOpen]
    );
    taskAssigned = await id(
      "INSERT INTO tasks (name, task_no, project_id, reporter_id, status_id, priority_id) SELECT 'Assigned Task', 1, $1, $2, $3, id FROM task_priorities LIMIT 1",
      [restrictedProject, adminUser, statusRest]
    );
    taskUnassigned = await id(
      "INSERT INTO tasks (name, task_no, sort_order, project_id, reporter_id, status_id, priority_id) SELECT 'Unassigned Task', 2, 1, $1, $2, $3, id FROM task_priorities LIMIT 1",
      [restrictedProject, adminUser, statusRest]
    );
    await db.query(
      `INSERT INTO tasks_assignees (task_id, team_member_id, project_member_id, assigned_by)
       SELECT $1, $2, id, $4 FROM project_members WHERE team_member_id = $2 AND project_id = $3`,
      [taskAssigned, restrictedMemberTm, restrictedProject, adminUser]
    );

    await db.query("INSERT INTO client_portal_task_settings (task_id, project_id, visibility) VALUES ($1, $2, 'client')", [taskOpen, project]);
    await db.query("INSERT INTO client_portal_task_settings (task_id, project_id, visibility) VALUES ($1, $2, 'client')", [taskAssigned, restrictedProject]);
    await db.query("INSERT INTO client_portal_task_settings (task_id, project_id, visibility) VALUES ($1, $2, 'client')", [taskUnassigned, restrictedProject]);

    file = await id(
      "INSERT INTO project_files (name, type, project_id, team_id, portal_visibility, status) VALUES ('brief.pdf', 'pdf', $1, $2, 'client', 'active')",
      [project, team]
    );
    approval = await id(
      `INSERT INTO client_portal_approvals (ref_no, organization_team_id, client_id, project_id, title, linked_type, item_name, approver_name, status, created_by, created_by_name)
       VALUES ('AP-0001', $1, $2, $3, 'Design Signoff', 'freeform', 'Design', 'Alice A', 'awaiting', $4, 'Admin')`,
      [team, clientA, project, adminUser]
    );
    changeRequest = await id(
      `INSERT INTO client_portal_change_requests (cr_no, organization_team_id, client_id, project_id, title, description, requester_contact_id, requester_name, status)
       VALUES ('CR-0001', $1, $2, $3, 'Add section', 'Please add', $4, 'Alice A', 'submitted')`,
      [team, clientA, project, contactA]
    );

    generalThreadA = await ensureThread(db, { teamId: team, projectId: null, clientId: clientA, context: { type: "client", ref_id: null }, userId: adminUser });
    generalThreadB = await ensureThread(db, { teamId: team, projectId: null, clientId: clientB, context: { type: "client", ref_id: null }, userId: adminUser });
    projectThread = await ensureThread(db, { teamId: team, projectId: project, clientId: clientA, context: { type: "project", ref_id: null }, userId: adminUser });
    taskThreadOpen = await ensureThread(db, { teamId: team, projectId: project, clientId: clientA, context: { type: "task", ref_id: taskOpen }, userId: adminUser });
    taskThreadAssigned = await ensureThread(db, { teamId: team, projectId: restrictedProject, clientId: clientA, context: { type: "task", ref_id: taskAssigned }, userId: adminUser });
    taskThreadUnassigned = await ensureThread(db, { teamId: team, projectId: restrictedProject, clientId: clientA, context: { type: "task", ref_id: taskUnassigned }, userId: adminUser });
    fileThread = await ensureThread(db, { teamId: team, projectId: project, clientId: clientA, context: { type: "file", ref_id: file }, userId: adminUser });
    approvalThread = await ensureThread(db, { teamId: team, projectId: project, clientId: clientA, context: { type: "approval", ref_id: approval }, userId: adminUser });
    crThread = await ensureThread(db, { teamId: team, projectId: project, clientId: clientA, context: { type: "change_request", ref_id: changeRequest }, userId: adminUser });

    // A thread left over from before the project moved to Client A (belongs to Client B).
    clientChangedThread = await id(
      `INSERT INTO client_portal_threads (organization_team_id, client_id, project_id, context_type, created_by_user_id)
       VALUES ($1, $2, $3, 'project', $4)`,
      [team, clientB, project, adminUser]
    );
    // Some services use their own connection, so they only see committed rows. Every test has its own team.
    await db.query("COMMIT");
  });

  it("enforces at most one General conversation per client via the partial unique index", async () => {
    const again = await ensureThread(db, { teamId: team, projectId: null, clientId: clientA, context: { type: "client", ref_id: null }, userId: adminUser });
    expect(again).toBe(generalThreadA);

    await expect(
      db.query(
        "INSERT INTO client_portal_threads (organization_team_id, client_id, project_id, context_type) VALUES ($1, $2, NULL, 'client')",
        [team, clientA]
      )
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("lets members open only the files attached to messages they can read", async () => {
    const attachTo = async (threadId: string, visibility = "client", deleted = false) => {
      const fileId = await id(
        "INSERT INTO project_files (name, type, project_id, team_id, status) VALUES ('note.pdf', 'pdf', $1, $2, 'active')",
        [project, team]
      );
      const message = await id(
        `INSERT INTO client_portal_thread_messages (thread_id, author_side, author_contact_id, author_name, body, visibility, deleted_at)
         VALUES ($1, 'client', $2, 'Alice A', 'See file', $3, CASE WHEN $4::boolean THEN NOW() END)`,
        [threadId, contactA, visibility, deleted]
      );
      await db.query("INSERT INTO client_portal_thread_message_attachments (message_id, file_id, file_name) VALUES ($1, $2, 'note.pdf')", [message, fileId]);
      return fileId;
    };
    const canOpen = async (userId: string, fileId: string) =>
      canOpenDiscussionFile(db, await resolveDiscussionScope(db, team, userId), fileId);

    const shared = await attachTo(projectThread);
    expect(await canOpen(memberUser, shared)).toBe(true);
    expect(await canOpen(accountOwnerUser, shared)).toBe(true);
    for (const userId of [nonMemberUser, guestUser, formerOwnerUser, restrictedMemberUser]) {
      expect(await canOpen(userId, shared)).toBe(false);
    }
    expect(await canOpen(memberUser, await attachTo(projectThread, "client_only"))).toBe(false);
    expect(await canOpen(memberUser, await attachTo(projectThread, "client", true))).toBe(false);
    expect(await canOpen(memberUser, await attachTo(approvalThread))).toBe(false);
    expect(await canOpen(memberUser, await attachTo(clientChangedThread))).toBe(false);
    expect(await canOpen(memberUser, file)).toBe(false); // on the project, but not attached to a message
  });

  it("closes a project's files to the previous client's account owner once the project moves", async () => {
    const message = await id(
      `INSERT INTO client_portal_thread_messages (thread_id, author_side, author_contact_id, author_name, body, visibility)
       VALUES ($1, 'client', $2, 'Alice A', 'See file', 'client')`,
      [projectThread, contactA]
    );
    await db.query("INSERT INTO client_portal_thread_message_attachments (message_id, file_id, file_name) VALUES ($1, $2, 'note.pdf')", [message, file]);
    const scope = await resolveDiscussionScope(db, team, accountOwnerUser);
    expect(await canOpenDiscussionFile(db, scope, file)).toBe(true);

    for (const nextClient of [clientB, null]) {
      await db.query("UPDATE projects SET client_id = $1 WHERE id = $2", [nextClient, project]);
      // The conversation is still their client's history; the file may hold the next client's version.
      expect((await getThread(db, scope, projectThread)).id).toBe(projectThread);
      expect(await canOpenDiscussionFile(db, scope, file)).toBe(false);
    }
  });

  it("does not tell the previous client's account owner what a moved project or task is called now", async () => {
    const owner = await resolveDiscussionScope(db, team, accountOwnerUser);
    const admin = await resolveDiscussionScope(db, team, adminUser);
    const read = async (scope: typeof owner, clientIds: string[] | null) => {
      const inbox = await getInbox(db, team, scope.userId, { type: null, clientId: null }, clientIds);
      return JSON.stringify([
        (await listThreads(scope, { limit: 100 })).items,
        await getThread(db, scope, taskThreadOpen),
        await getThread(db, scope, fileThread),
        (await listThreads(scope, { search: "Beta secret" })).items,
        inbox.items,
        (await getOrganizationOverview(db, team, scope.userId, clientA, clientIds)).needs_attention,
        (await listApprovals(team, {}, clientIds)).items,
        (await listApprovals(team, { search: "Beta secret" }, clientIds)).items,
        await getApproval(db, team, approval, clientIds !== null),
        (await listChangeRequests(team, {}, clientIds)).items,
        (await listChangeRequests(team, { search: "Beta secret" }, clientIds)).items,
        await getChangeRequest(db, team, changeRequest, clientIds !== null),
      ]);
    };
    expect((await getThread(db, owner, taskThreadOpen)).context.label).toBe("Task: Open Task");
    expect((await getThread(db, owner, fileThread)).project_name).toBe("Main Project");

    await db.query(
      `INSERT INTO client_portal_thread_messages (thread_id, author_side, author_contact_id, author_name, body, visibility)
       VALUES ($1, 'client', $2, 'Alice A', 'Any news?', 'client')`,
      [taskThreadOpen, contactA]
    );

    await db.query("UPDATE projects SET client_id = $1, name = 'Beta secret project' WHERE id = $2", [clientB, project]);
    await db.query("UPDATE client_portal_task_settings SET client_title = 'Beta secret task' WHERE task_id = $1", [taskOpen]);
    await db.query("UPDATE tasks SET name = 'Beta secret task' WHERE id = $1", [taskOpen]);
    await db.query("UPDATE project_files SET name = 'Beta secret file' WHERE id = $1", [file]);
    // A task of a project that is still theirs moved on its own.
    const status = await one("SELECT status_id FROM tasks WHERE id = $1", [taskOpen]);
    await db.query("UPDATE tasks SET project_id = $1, status_id = $2, name = 'Beta secret moved', task_no = 9, sort_order = 9 WHERE id = $3", [project, status.status_id, taskAssigned]);

    expect(await read(owner, [clientA])).not.toContain("Beta secret");
    expect(await getThread(db, owner, taskThreadOpen)).toMatchObject({ project_name: null, context: { label: "Task" }, client_changed: true });
    expect((await getThread(db, owner, fileThread)).context.label).toBe("File");
    expect((await getThread(db, owner, taskThreadAssigned)).context.label).toBe("Task");

    const seenByAdmin = await read(admin, null);
    for (const name of ["project", "task", "file"]) expect(seenByAdmin).toContain(`Beta secret ${name}`);
  });

  it("mentions only staff who can open the discussion, because a mention sends the start of the comment", async () => {
    const scope = await resolveDiscussionScope(db, team, adminUser);
    const mention = (threadId: string, userId: string) =>
      postStaffMessage({ scope, actor: actorFor(adminUser), threadId, body: { visibility: "internal", text: "Secret", mention_user_ids: [userId] } as any });
    const refused = { status: 400, code: "INVALID_MENTION" };

    await expect(mention(projectThread, memberUser)).resolves.toBeDefined();
    await expect(mention(taskThreadAssigned, restrictedMemberUser)).resolves.toBeDefined();
    await expect(mention(projectThread, guestUser)).rejects.toMatchObject(refused);
    await expect(mention(taskThreadUnassigned, restrictedMemberUser)).rejects.toMatchObject(refused);
    for (const threadId of [approvalThread, crThread, clientChangedThread]) {
      await expect(mention(threadId, memberUser)).rejects.toMatchObject(refused);
    }

    const offered = async (projectId: string, threadId?: string) =>
      (await getMemberMentionOptions(db, scope, projectId, threadId)).map(person => person.id);
    expect(await offered(project)).toEqual([memberUser]);
    expect(await offered(project, projectThread)).toEqual([memberUser]);
    expect(await offered(project, approvalThread)).toEqual([]);
    expect(await offered(restrictedProject, taskThreadAssigned)).toEqual([restrictedMemberUser]);
    expect(await offered(restrictedProject, taskThreadUnassigned)).toEqual([]);
  });

  it("follows the assignee rule of the project a task has moved to", async () => {
    const scope = await resolveDiscussionScope(db, team, memberUser);
    const adminScope = await resolveDiscussionScope(db, team, adminUser);
    const mention = () =>
      postStaffMessage({ scope: adminScope, actor: actorFor(adminUser), threadId: taskThreadOpen, body: { visibility: "internal", text: "Note", mention_user_ids: [memberUser] } as any });
    expect((await getThread(db, scope, taskThreadOpen)).id).toBe(taskThreadOpen);

    await db.query(
      `UPDATE tasks SET project_id = $1, task_no = 3, sort_order = 2,
              status_id = (SELECT id FROM task_statuses WHERE project_id = $1 LIMIT 1) WHERE id = $2`,
      [restrictedProject, taskOpen]
    );
    await expect(getThread(db, scope, taskThreadOpen)).rejects.toMatchObject({ status: 404 });
    await expect(mention()).rejects.toMatchObject({ status: 400, code: "INVALID_MENTION" });

    await db.query(
      `INSERT INTO tasks_assignees (task_id, team_member_id, project_member_id, assigned_by)
       SELECT $1, $2, id, $4 FROM project_members WHERE team_member_id = $2 AND project_id = $3`,
      [taskOpen, memberTm, project, adminUser]
    );
    expect((await getThread(db, scope, taskThreadOpen)).id).toBe(taskThreadOpen);
    await expect(mention()).resolves.toBeDefined();
  });

  it("enforces who can list and open each thread type", async () => {
    const scopeOf = (userId: string) => resolveDiscussionScope(db, team, userId);

    const adminScope = await scopeOf(adminUser);
    expect(adminScope.isAdmin).toBe(true);
    for (const threadId of [generalThreadA, generalThreadB, projectThread, taskThreadOpen, fileThread, approvalThread, crThread, clientChangedThread]) {
      expect((await getThread(db, adminScope, threadId)).id).toBe(threadId);
    }

    const memberScope = await scopeOf(memberUser);
    for (const allowed of [projectThread, taskThreadOpen, fileThread]) {
      expect((await getThread(db, memberScope, allowed)).id).toBe(allowed);
    }
    for (const denied of [generalThreadA, generalThreadB, approvalThread, crThread, clientChangedThread]) {
      await expect(getThread(db, memberScope, denied)).rejects.toMatchObject({ status: 404 });
    }
    const memberCtx = await getContextOptions(db, memberScope, project);
    expect(memberCtx.approvals).toEqual([]);

    const nonMemberScope = await scopeOf(nonMemberUser);
    for (const denied of [generalThreadA, projectThread, taskThreadOpen, fileThread, approvalThread, crThread]) {
      await expect(getThread(db, nonMemberScope, denied)).rejects.toMatchObject({ status: 404 });
    }

    const guestScope = await scopeOf(guestUser);
    expect(guestScope.isGuest).toBe(true);
    expect((await listThreads(guestScope, {})).items).toEqual([]);
    const listed = async (scope: typeof guestScope) => (await listThreads(scope, {})).items.map(thread => thread.id).sort();
    expect(await listed(memberScope)).toEqual([projectThread, taskThreadOpen, fileThread].sort());
    expect(await listed(nonMemberScope)).toEqual([]);
    expect((await listed(adminScope)).length).toBe(10);

    const ownerScope = await scopeOf(accountOwnerUser);
    expect((await getThread(db, ownerScope, generalThreadA)).id).toBe(generalThreadA);
    // Every thread type of their own client, and nothing of another client.
    expect(await listed(ownerScope)).toEqual(
      [generalThreadA, projectThread, taskThreadOpen, taskThreadAssigned, taskThreadUnassigned, fileThread, approvalThread, crThread].sort()
    );
    for (const denied of [generalThreadB, clientChangedThread]) {
      await expect(getThread(db, ownerScope, denied)).rejects.toMatchObject({ status: 404 });
    }

    const formerScope = await scopeOf(formerOwnerUser);
    await expect(getThread(db, formerScope, generalThreadA)).rejects.toMatchObject({ status: 404 });

    const restrictedScope = await scopeOf(restrictedMemberUser);
    expect((await getThread(db, restrictedScope, taskThreadAssigned)).id).toBe(taskThreadAssigned);
    await expect(getThread(db, restrictedScope, taskThreadUnassigned)).rejects.toMatchObject({ status: 404 });
  });

  it("blocks reactions, mark-done, and discussion targets outside caller scope", async () => {
    const approvalMsg = await id(
      `INSERT INTO client_portal_thread_messages (thread_id, visibility, author_side, author_name, body)
       VALUES ($1, 'client', 'client', 'Alice', '<p>Need approval</p>')`,
      [approvalThread]
    );
    const memberScope = await resolveDiscussionScope(db, team, memberUser);
    await expect(toggleStaffMessageReaction(memberScope, "Member", approvalMsg, "👍")).rejects.toMatchObject({ status: 404 });
    await expect(markThreadDone(db, { scope: memberScope, threadId: approvalThread, messageId: approvalMsg })).rejects.toMatchObject({ status: 404 });

    const ownerTargets = await getDiscussionTargets(db, await resolveDiscussionScope(db, team, accountOwnerUser));
    expect(ownerTargets.clients.map(c => c.id)).toEqual([clientA]);
    const targetsFor = async (userId: string, clientId: string) =>
      (await getDiscussionTargets(db, await resolveDiscussionScope(db, team, userId), { clientId })).clients.map(c => c.id);
    expect(await targetsFor(adminUser, clientB)).toEqual([clientB]);
    expect(await targetsFor(accountOwnerUser, clientB)).toEqual([]);
    expect(ownerTargets.clients[0]).toMatchObject({ can_message_general: true });
    expect(ownerTargets.clients[0].projects.map(p => p.id).sort()).toEqual([project, restrictedProject].sort());

    const ownerOpts = await getGeneralThreadOptions(db, await resolveDiscussionScope(db, team, accountOwnerUser), clientA);
    expect(ownerOpts.mentions.map(m => m.id).sort()).toEqual([contactA, contactNoProjects].sort());
    expect(ownerOpts.members.map(m => m.id)).toEqual(expect.arrayContaining([adminUser, accountOwnerUser]));
  });

  it("lets the client and the team start the same General conversation at the same moment", async () => {
    await db.query("DELETE FROM client_portal_threads WHERE client_id = $1 AND context_type = 'client'", [clientA]);
    const scope = await resolveDiscussionScope(db, team, adminUser);
    const context = { type: "client" as const, ref_id: null };
    const sent = await Promise.all([
      ...[1, 2, 3].map(n => postClientComment(subjectFor(clientA, contactA), { context, text: `Client ${n}` }).then(posted => posted.thread_id)),
      ...[1, 2, 3].map(n => startThread({ scope, actor: actorFor(adminUser), body: { organization_id: clientA, context, message: `Team ${n}` } }).then(thread => thread.id)),
    ]);
    expect(new Set(sent).size).toBe(1);

    await db.query("DELETE FROM client_portal_threads WHERE client_id = $1 AND context_type = 'client'", [clientB]);
    await expect(startThread({ scope, actor: actorFor(adminUser), body: { organization_id: clientB, context, message: " " } })).rejects.toMatchObject({ status: 400 });
    expect((await one("SELECT COUNT(*)::int AS n FROM client_portal_threads WHERE client_id = $1 AND context_type = 'client'", [clientB])).n).toBe(0);
  });

  it("keeps two clients completely isolated in General and lets a zero-project contact read and notify", async () => {
    const msgA = await id(
      `INSERT INTO client_portal_thread_messages (thread_id, visibility, author_side, author_user_id, author_name, body)
       VALUES ($1, 'client', 'internal', $2, 'Admin', '<p>Alpha secret</p>')`,
      [generalThreadA, adminUser]
    );
    await db.query(
      `INSERT INTO client_portal_thread_messages (thread_id, visibility, author_side, author_user_id, author_name, body)
       VALUES ($1, 'client', 'internal', $2, 'Admin', '<p>Beta secret</p>')`,
      [generalThreadB, adminUser]
    );
    await db.query(
      `INSERT INTO client_portal_notifications (client_id, organization_team_id, type, reference_id, title, message, metadata)
       VALUES ($1, $2, 'discussion', $3, 'General msg', 'Alpha secret', '{"project_id": null}'::jsonb)`,
      [clientA, team, generalThreadA]
    );

    const noProjectThreads = await listClientThreads(subjectFor(clientA, contactNoProjects, "member"));
    expect(noProjectThreads.map(t => t.id)).toEqual([generalThreadA]);
    expect(noProjectThreads[0].project_id).toBeNull();

    const filteredByProject = await listClientThreads(subjectFor(clientA, contactA, "admin"), project);
    expect(filteredByProject.some(t => t.id === generalThreadA)).toBe(false);

    const clientBThreads = await listClientThreads(subjectFor(clientB, contactB, "admin"));
    expect(clientBThreads.map(t => t.id)).toEqual([generalThreadB]);

    const noProjectNotifs = await listClientNotifications(db, subjectFor(clientA, contactNoProjects, "member"));
    expect(noProjectNotifs.items.map(i => i.target)).toEqual([{ page: "thread", projectId: null, id: generalThreadA }]);

    const clientBNotifs = await listClientNotifications(db, subjectFor(clientB, contactB, "admin"));
    expect(clientBNotifs.items).toEqual([]);

    // Sanity check: the message exists and isn't accidentally empty.
    expect(msgA).toBeTruthy();

    // Staff recipients for General include Admin + active Account Owner, never former owner or Client B users.
    await db.query(
      `INSERT INTO client_portal_thread_messages (thread_id, visibility, author_side, author_user_id, author_name, body)
       VALUES ($1, 'client', 'internal', $2, 'Former Owner', '<p>Earlier message</p>')`,
      [generalThreadA, formerOwnerUser]
    );
    const recipients = await getDiscussionStaffRecipients(db, team, generalThreadA);
    expect(recipients.map(r => r.user_id).sort()).toEqual([adminUser, accountOwnerUser].sort());
    expect(recipients.find(r => r.user_id === adminUser)?.is_admin).toBe(true);
    expect(recipients.find(r => r.user_id === accountOwnerUser)?.is_admin).toBe(false);

    // Zero-project contact can post in General without a project_id.
    const posted = await postClientComment(subjectFor(clientA, contactNoProjects, "member"), {
      context: { type: "client", ref_id: null },
      text: "Hello from General",
    });
    expect(posted.thread_id).toBe(generalThreadA);

    // Account owner can post in General, and former owner cannot.
    const ownerScope = await resolveDiscussionScope(db, team, accountOwnerUser);
    const formerScope = await resolveDiscussionScope(db, team, formerOwnerUser);
    expect(formerOwnerTm).toBeTruthy();
    await expect(
      postStaffMessage({
        scope: ownerScope,
        actor: actorFor(accountOwnerUser, "Account Owner"),
        threadId: generalThreadA,
        body: { visibility: "client", text: "Hi there" },
      })
    ).resolves.toBeDefined();
    await expect(
      postStaffMessage({
        scope: formerScope,
        actor: actorFor(formerOwnerUser, "Former Owner"),
        threadId: generalThreadA,
        body: { visibility: "client", text: "Should fail" },
      })
    ).rejects.toMatchObject({ status: 404 });
  });
});
