import { randomUUID } from "crypto";
import { Client } from "pg";

jest.mock("../config/db", () => {
  const pool = new (jest.requireActual("pg").Pool)({ connectionString: process.env.CLIENT_MOVE_TEST_DATABASE_URL });
  return { __esModule: true, default: { query: (sql: string, params?: unknown[]) => pool.query(sql, params), pool } };
});
jest.mock("../services/client-portal-v2/notify.service", () => ({
  ...jest.requireActual("../services/client-portal-v2/notify.service"),
  notifyClientUsers: jest.fn(),
  notifyStaff: jest.fn(),
}));

jest.mock("../shared/storage", () => ({ ...jest.requireActual("../shared/storage"), finishDirectUpload: jest.fn(async () => 10), createPendingUploadUrl: jest.fn(async () => "https://storage.test/upload"), objectExists: jest.fn(async () => true), createPresignedUrlWithClient: jest.fn(async () => "https://storage.test/download") }));

import pool from "../config/db";
import ClientPortalProjectsController from "../controllers/client-portal/client-portal-projects-controller";
import PortalProjectsController from "../controllers/client-portal/v2/portal-projects-controller";
import PortalWorkflowController from "../controllers/client-portal/v2/portal-workflow-controller";
import clientPortalStaffAccess from "../middlewares/client-portal-staff-access";

import { listClientNotifications } from "../services/client-portal-v2/client-notifications.service";
import { getClientDashboard, getHiddenSummary, listClientFiles, listClientMilestones, listClientProjects, listClientTasks, listRecentActivity } from "../services/client-portal-v2/client-read.service";
import { getClientSections, saveClientSections } from "../services/client-portal-v2/client-sections";
import { accessClientFile } from "../services/client-portal-v2/client-write.service";
import type { DiscussionScope } from "../services/client-portal-v2/discussion-access";
import { activeProjectContacts, ensureThread, getContextOptions, getMentionOptions } from "../services/client-portal-v2/discussions.service";
import { confirmFileVersion, confirmPortalFile, presignPortalFile, updatePortalFile } from "../services/client-portal-v2/files.service";
import { ensureProjectSettings, linkProjectToClient, PROJECT_HAS_SAVED_SHARING_SQL } from "../services/client-portal-v2/project-core";
import { withTransaction } from "../services/client-contacts-service";
import { createApproval, resubmitApproval, sendApproval } from "../services/client-portal-v2/approvals.service";
import { convertChangeRequestToWork } from "../services/client-portal-v2/change-requests.service";
import { notifyStaff } from "../services/client-portal-v2/notify.service";
import { addClient } from "../services/client-portal-v2/onboard.service";
import { getPortalProjectStats, getProjectOverview, publishProjectUpdate, setProjectPortal, updateProjectOverview } from "../services/client-portal-v2/projects.service";
import { savePortalSettingsV2 } from "../services/client-portal-v2/settings.service";
import { completeMilestone, createMilestone, deleteMilestone, updateMilestone } from "../services/client-portal-v2/milestones.service";
import { updatePortalTask } from "../services/client-portal-v2/tasks.service";
import { CONTACT_CAN_OPEN_PROJECT_SQL } from "../services/client-portal-v2/scope";
import type { ClientSubject } from "../services/client-portal-v2/subject";
import { createPresignedUrlWithClient } from "../shared/storage";

// Needs a disposable database with the base schema and every migration applied, named client_move_test_*.
// Each test runs in a transaction that is rolled back, except the ones that need a second connection.
const url = process.env.CLIENT_MOVE_TEST_DATABASE_URL;
const describeDatabase = url ? describe : describe.skip;

describeDatabase("changing a project's client (PostgreSQL)", () => {
  const db = new Client({ connectionString: url });
  const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0];
  const id = async (sql: string, params: unknown[] = []): Promise<string> => (await one(`${sql} RETURNING id`, params)).id;

  let user: string;
  let team: string;
  let clientA: string;
  let clientB: string;
  let adminA: string;
  let adminB: string;
  let project: string;
  let task: string;
  let file: string;

  const contact = async (clientId: string, name: string): Promise<string> => {
    const login = await id("INSERT INTO client_users (client_id, email, name, status) VALUES ($1, $2, $3, 'active')", [
      clientId, `${randomUUID()}@example.com`, name,
    ]);
    return id(
      `INSERT INTO client_contacts (team_id, client_id, name, email, role, client_user_id, activated_at)
       VALUES ($1, $2, $3, $4, 'admin', $5, NOW())`,
      [team, clientId, name, `${randomUUID()}@example.com`, login]
    );
  };
  const subject = (clientId: string, contactId: string): ClientSubject => ({
    contactId, clientId, teamId: team, role: "admin", name: "Someone", email: "someone@example.com", clientUserId: null,
  });
  const moveTo = (clientId: string | null) => db.query("UPDATE projects SET client_id = $1 WHERE id = $2", [clientId, project]);
  const turnPortalOn = () => db.query("UPDATE project_client_settings SET portal_enabled = TRUE WHERE project_id = $1", [project]);
  const sharing = () => one(
    `SELECT s.portal_enabled, s.client_summary, s.internal_notes,
            (SELECT visibility FROM client_portal_task_settings WHERE task_id = $2) AS task,
            (SELECT portal_visibility FROM project_files WHERE id = $3) AS file,
            (SELECT first_shared_version FROM project_files WHERE id = $3) AS first_shared_version,
            (SELECT visibility FROM client_portal_milestones WHERE project_id = $1) AS milestone,
            (SELECT COUNT(*)::int FROM client_contact_project_access WHERE project_id = $1) AS people
       FROM project_client_settings s WHERE s.project_id = $1`,
    [project, task, file]
  );
  const RESET = { portal_enabled: false, client_summary: "", task: "internal", file: "internal", first_shared_version: null, milestone: "internal", people: 0 };
  const anotherProject = async (clientId: string | null, key: string) => id(
    `INSERT INTO projects (name, key, color_code, team_id, owner_id, client_id, status_id, health_id, priority_id)
     SELECT $3::text, $3::text, color_code, team_id, owner_id, $2, status_id, health_id, priority_id FROM projects WHERE id = $1`,
    [project, clientId, key]
  );
  const statusIn = (target: string) => id(
    "INSERT INTO task_statuses (name, project_id, team_id, category_id) SELECT 'To do', $1, $2, id FROM sys_task_status_categories LIMIT 1",
    [target, team]
  );
  const MOVE_TASK = "UPDATE tasks SET project_id = $1, status_id = $2 WHERE id = $3";
  const audit = async () =>
    (await db.query("SELECT * FROM client_portal_audit_events WHERE project_id = $1 AND event_key = 'Project portal disabled'", [project])).rows;
  const save = async (body: Record<string, unknown>) => {
    const current = await one("SELECT name, key, color_code, status_id, health_id, priority_id FROM projects WHERE id = $1", [project]);
    await db.query("SELECT update_project($1::json)", [JSON.stringify({ ...current, id: project, team_id: team, user_id: user, ...body })]);
    return (await one("SELECT client_id FROM projects WHERE id = $1", [project])).client_id;
  };

  beforeAll(async () => {
    await db.connect();
    const { name } = await one("SELECT current_database() AS name");
    if (!name.startsWith("client_move_test_")) throw new Error("Tests require a disposable client_move_test database");
  });
  afterAll(async () => {
    await db.end();
    await pool.pool.end();
  });
  afterEach(() => db.query("ROLLBACK"));

  beforeEach(async () => {
    await db.query("BEGIN");
    user = await id("INSERT INTO users (name, email, timezone_id) SELECT 'Sam Staff', $1, id FROM timezones LIMIT 1", [`${randomUUID()}@example.com`]);
    const organization = await id("INSERT INTO organizations (organization_name, user_id) VALUES ('Org', $1)", [user]);
    team = await id("INSERT INTO teams (name, user_id, organization_id) VALUES ('Team', $1, $2)", [user, organization]);
    clientA = await id("INSERT INTO clients (name, company_name, team_id) VALUES ('Alpha', 'Alpha Ltd', $1)", [team]);
    clientB = await id("INSERT INTO clients (name, company_name, team_id) VALUES ('Beta', 'Beta Ltd', $1)", [team]);
    adminA = await contact(clientA, "Ann");
    adminB = await contact(clientB, "Ben");
    project = await id(
      `INSERT INTO projects (name, key, color_code, team_id, owner_id, client_id, status_id, health_id, priority_id)
       SELECT 'Website', 'WEB', '#70a6f3', $1, $2, $3, (SELECT id FROM sys_project_statuses LIMIT 1),
              (SELECT id FROM sys_project_healths LIMIT 1), (SELECT id FROM sys_project_priorities LIMIT 1)`,
      [team, user, clientA]
    );
    const status = await id(
      "INSERT INTO task_statuses (name, project_id, team_id, category_id) SELECT 'To do', $1, $2, id FROM sys_task_status_categories LIMIT 1",
      [project, team]
    );
    task = await id(
      `INSERT INTO tasks (name, task_no, project_id, reporter_id, status_id, priority_id)
       SELECT 'Secret task', 1, $1, $2, $3, id FROM task_priorities LIMIT 1`,
      [project, user, status]
    );
    file = await id(
      `INSERT INTO project_files (name, type, project_id, team_id, portal_visibility, first_shared_version)
       VALUES ('contract.pdf', 'pdf', $1, $2, 'client', 1)`,
      [project, team]
    );
    await db.query(
      `INSERT INTO project_client_settings (project_id, team_id, portal_enabled, client_summary, internal_notes)
       VALUES ($1, $2, TRUE, '<p>Made for Alpha</p>', '<p>Note</p>')`,
      [project, team]
    );
    await db.query("INSERT INTO client_portal_task_settings (task_id, project_id, visibility) VALUES ($1, $2, 'client')", [task, project]);
    await db.query(
      "INSERT INTO client_portal_milestones (team_id, project_id, name, target_date, visibility) VALUES ($1, $2, 'Launch', CURRENT_DATE, 'client')",
      [team, project]
    );
    await db.query("INSERT INTO client_contact_project_access (client_contact_id, project_id) VALUES ($1, $2)", [adminA, project]);
    await db.query(
      "INSERT INTO project_client_updates (project_id, team_id, author_name, body, client_id) VALUES ($1, $2, 'Sam', 'For Alpha only', $3)",
      [project, team, clientA]
    );
  });

  it.each([["another client", () => clientB], ["no client", () => null]])("stops sharing everything when the project moves to %s", async (_label, target) => {
    await moveTo(target());

    expect(await sharing()).toMatchObject(RESET);
    expect((await sharing()).internal_notes).toBe("<p>Note</p><p>Summary shown to the previous client:</p><p>Made for Alpha</p>");
    const [event, ...more] = await audit();
    expect(more).toHaveLength(0);
    expect(event).toMatchObject({ client_id: clientA, client_name: "Alpha Ltd", actor_name: "System", actor_side: "internal" });
    expect(event.metadata).toEqual({ portal_was_on: true, summary_moved: true, milestone_source_reset: true, tasks: 1, files: 1, milestones: 1, users: 1, reason: "client_changed" });
  });

  it("hides phases from the next client when the portal was already off", async () => {
    await db.query("UPDATE project_client_settings SET portal_enabled = FALSE, milestone_source = 'worklenz' WHERE project_id = $1", [project]);
    await moveTo(clientB);
    expect((await one("SELECT milestone_source FROM project_client_settings WHERE project_id = $1", [project])).milestone_source).toBe("manual");
    expect((await audit())[0].metadata.portal_was_on).toBe(false);
  });

  it("stops sharing a task that moves to another client's project, and follows one that stays with its client", async () => {
    const move = async (target: string) => {
      await db.query(MOVE_TASK, [target, await statusIn(target), task]);
      return one("SELECT project_id, visibility FROM client_portal_task_settings WHERE task_id = $1", [task]);
    };
    const same = await anotherProject(clientA, "SAM");
    expect(await move(same)).toEqual({ project_id: same, visibility: "client" });
    await moveTo(clientB); // the task is no longer in this project
    expect((await sharing()).task).toBe("client");
    await db.query("UPDATE projects SET client_id = $1 WHERE id = $2", [clientB, same]);
    expect((await sharing()).task).toBe("internal");

    await db.query("UPDATE client_portal_task_settings SET visibility = 'client' WHERE task_id = $1", [task]);
    const unlinked = await anotherProject(null, "NON");
    expect(await move(unlinked)).toEqual({ project_id: unlinked, visibility: "internal" });
  });

  it("records a change that only moved the summary", async () => {
    await db.query("SELECT client_portal_reset_project_sharing($1)", [project]);
    await db.query("UPDATE project_client_settings SET client_summary = '<p>Draft</p>' WHERE project_id = $1", [project]);
    await moveTo(clientB);
    expect((await audit()).map(event => event.metadata.summary_moved)).toEqual([true]);
  });

  it("lists the project's phases in the staff order (highest sort_index first), but only when they are its milestones", async () => {
    await db.query(
      "INSERT INTO project_phases (name, color_code, project_id, sort_index) VALUES ('Build', '#70a6f3', $1, 1), ('Kickoff', '#70a6f3', $1, 2)",
      [project]
    );
    const phases = async () => (await listClientProjects(db, subject(clientA, adminA)))[0].phases;
    const milestonesFrom = (source: string) =>
      db.query("UPDATE project_client_settings SET milestone_source = $1 WHERE project_id = $2", [source, project]);
    await milestonesFrom("worklenz");
    expect(await phases()).toEqual(["Kickoff", "Build"]);
    await milestonesFrom("manual");
    expect(await phases()).toEqual([]);
  });

  it("does not show phases as milestones to the new client until staff choose them again", async () => {
    await db.query(
      "INSERT INTO project_phases (name, color_code, project_id, start_date, end_date) VALUES ('Phase for Alpha', '#70a6f3', $1, NOW(), NOW())",
      [project]
    );
    await db.query("UPDATE project_client_settings SET milestone_source = 'worklenz' WHERE project_id = $1", [project]);
    expect((await listClientProjects(db, subject(clientA, adminA)))[0].shared_counts.milestones).toBe(1);
    await moveTo(clientB);
    await turnPortalOn();
    expect((await listClientProjects(db, subject(clientB, adminB)))[0].shared_counts.milestones).toBe(0);
  });

  describe("what a client gets in the portal", () => {
    const actor = { side: "internal" as const, name: "Sam Staff" };
    const ann = () => subject(clientA, adminA);
    const forEveryone = async (patch: Record<string, boolean>) =>
      savePortalSettingsV2(db, { teamId: team, actor: { ...actor, userId: user }, patch });
    const forAlpha = (body: Record<string, unknown>) =>
      saveClientSections(db, { teamId: team, clientId: clientA, actor: { ...actor, userId: user }, body });
    const seen = async () => {
      const [row] = await listClientProjects(db, ann());
      return {
        progress: row.progress,
        counts: row.shared_counts,
        milestones: (await listClientMilestones(db, ann(), project)).map(item => item.name),
        tasks: (await listClientTasks(db, ann(), project)).length,
        files: (await listClientFiles(db, ann(), project)).length,
        upcoming: (await getClientDashboard(db, ann())).upcoming_milestones.length,
        activity: (await listRecentActivity(db, ann(), [project])).map(item => item.kind),
      };
    };
    const ALL = {
      progress: expect.any(Number), counts: { milestones: 1, tasks: 1, files: 1 }, milestones: ["Launch"], tasks: 1, files: 1, upcoming: 1, activity: ["project", "file"],
    };
    const NOTHING = {
      progress: null, counts: { milestones: 0, tasks: 0, files: 0 }, milestones: [], tasks: 0, files: 0, upcoming: 0, activity: ["project"],
    };
    beforeEach(() => db.query("UPDATE project_client_settings SET milestone_source = 'manual' WHERE project_id = $1", [project]));
    const sorted = <T extends { activity: string[] }>(value: T) => ({ ...value, activity: [...value.activity].sort() });

    it("is every shared item until somebody turns a section off", async () => {
      expect(sorted(await seen())).toEqual(sorted(ALL));
    });

    it("leaves out a section the workspace turned off, and brings it back for a client that has it on", async () => {
      await forEveryone({ show_progress: false, show_tasks: false, show_files: false });
      expect(await seen()).toEqual(NOTHING);
      await forAlpha({ progress: true, tasks: true, files: true });
      expect(sorted(await seen())).toEqual(sorted(ALL));
      await forAlpha({ progress: null, tasks: null, files: null });
      expect(await seen()).toEqual(NOTHING);
    });

    it("hides the phase names with progress, also when phases are the milestones", async () => {
      await db.query("INSERT INTO project_phases (name, color_code, project_id, start_date, end_date) VALUES ('Build', '#70a6f3', $1, NOW(), NOW())", [project]);
      await db.query("UPDATE project_client_settings SET milestone_source = 'worklenz', current_phase = 'Build' WHERE project_id = $1", [project]);
      expect((await listClientProjects(db, ann()))[0]).toMatchObject({ phase: "Build", phases: ["Build"] });
      await forAlpha({ progress: false });
      expect((await listClientProjects(db, ann()))[0]).toMatchObject({ phase: null, phases: [], progress: null });
      expect(await listClientMilestones(db, ann(), project)).toEqual([]);
      expect((await getHiddenSummary(db, ann())).milestones).toBe(1);
      await forAlpha({ progress: null });
      expect((await getHiddenSummary(db, ann())).milestones).toBe(0);
    });

    it("turns a section off for one client only, and never shares an internal item by turning it on", async () => {
      await forAlpha({ tasks: false });
      expect(await seen()).toMatchObject({ tasks: 0, files: 1, counts: { tasks: 0 } });
      expect(await getClientSections(db, team, clientB)).toMatchObject({ tasks: true });
      await db.query("UPDATE client_portal_task_settings SET visibility = 'internal' WHERE task_id = $1", [task]);
      await forAlpha({ tasks: true });
      expect((await seen()).tasks).toBe(0);
    });

    it("keeps notifications about a hidden file or milestone out of the list", async () => {
      const milestone = (await one("SELECT id FROM client_portal_milestones WHERE project_id = $1", [project])).id;
      for (const [type, reference] of [["file", file], ["milestone", milestone]]) {
        await db.query(
          `INSERT INTO client_portal_notifications (client_id, organization_team_id, type, title, message, reference_id, metadata)
           VALUES ($1, $2, $3, 'T', 'M', $4, jsonb_build_object('project_id', $5::text))`,
          [clientA, team, type, reference, project]
        );
      }
      const list = async () => {
        const { items, unread_count } = await listClientNotifications(db, ann());
        return [items.length, unread_count];
      };
      expect(await list()).toEqual([2, 2]);
      await forAlpha({ files: false });
      expect(await list()).toEqual([1, 1]);
      await forAlpha({ progress: false });
      expect(await list()).toEqual([0, 0]);
    });

    it("records each change of a client's setting, and refuses a wrong one or another team's client", async () => {
      expect(await forAlpha({ files: false, tasks: null })).toMatchObject({
        workspace: { progress: true, tasks: true, files: true, invoices: false },
        overrides: { progress: null, tasks: null, files: false, invoices: null },
      });
      await forAlpha({ files: false });
      const events = (await db.query("SELECT client_id, client_name, target_label, metadata FROM client_portal_audit_events WHERE event_key = 'Permission setting changed' AND team_id = $1", [team])).rows;
      expect(events).toEqual([{ client_id: clientA, client_name: "Alpha Ltd", target_label: "Show files: Off", metadata: { setting: "Show files", from: null, to: false } }]);

      await expect(forAlpha({ tickets: true })).rejects.toMatchObject({ status: 400 });
      await expect(forAlpha({ files: "no" })).rejects.toMatchObject({ status: 400 });
      await expect(
        saveClientSections(db, { teamId: randomUUID(), clientId: clientA, actor: { ...actor, userId: user }, body: { files: true } })
      ).rejects.toMatchObject({ status: 404 });
    });

    it("starts a new project's uploads from the workspace default", async () => {
      const uploads = async (key: string) => {
        const target = await anotherProject(clientA, key);
        await ensureProjectSettings(db, team, target);
        return (await one("SELECT allow_client_uploads, portal_enabled FROM project_client_settings WHERE project_id = $1", [target]));
      };
      expect(await uploads("UPA")).toEqual({ allow_client_uploads: true, portal_enabled: false });
      await forEveryone({ allow_client_uploads_default: false });
      expect(await uploads("UPB")).toEqual({ allow_client_uploads: false, portal_enabled: false });
    });
  });

  describe("with another request in progress", () => {
    beforeEach(() => db.query("COMMIT"));
    const actor = { side: "internal" as const, name: "Sam Staff" };

    it("opens a hidden file only when it was sent to this client, or comes from this person", async () => {
      await saveClientSections(db, { teamId: team, clientId: clientA, actor: { ...actor, userId: user }, body: { files: false } });
      const open = () => accessClientFile(subject(clientA, adminA), { fileId: file, action: "preview" }).then(() => 200, error => error.status ?? error);
      expect(await open()).toBe(404);

      await db.query("UPDATE project_files SET uploaded_by_contact_id = $1 WHERE id = $2", [adminA, file]);
      expect(await open()).toBe(200);
      await db.query("UPDATE project_files SET uploaded_by_contact_id = NULL WHERE id = $1", [file]);

      const approval = (await createApproval({
        teamId: team, userId: user, actor: { ...actor, userId: user },
        body: { project_id: project, title: "Contract", approver_ids: [adminA], linked_item: { type: "file", id: file } } as never,
      })).id;
      await db.query("UPDATE client_portal_approvals SET status = 'draft' WHERE id = $1", [approval]);
      expect(await open()).toBe(404);
      await db.query("UPDATE client_portal_approvals SET status = 'awaiting' WHERE id = $1", [approval]);
      expect(await open()).toBe(200);
      await db.query("UPDATE client_portal_approvals SET status = 'draft' WHERE id = $1", [approval]);

      const thread = await ensureThread(db, { teamId: team, projectId: project, clientId: clientA, context: { type: "project", ref_id: null }, userId: user } as never);
      const message = await id(
        "INSERT INTO client_portal_thread_messages (thread_id, author_side, author_name, body, visibility) VALUES ($1, 'internal', 'Sam', 'See this', 'internal')",
        [thread]
      );
      await db.query("INSERT INTO client_portal_thread_message_attachments (message_id, file_id, file_name) VALUES ($1, $2, 'contract.pdf')", [message, file]);
      expect(await open()).toBe(404);
      await db.query("UPDATE client_portal_thread_messages SET visibility = 'client' WHERE id = $1", [message]);
      expect(await open()).toBe(200);
    });

    it("opens a file sent about a change request only for the people who see that request", async () => {
      const login = await contact(clientA, "Mia");
      await db.query("UPDATE client_contacts SET role = 'member' WHERE id = $1", [login]);
      await db.query("INSERT INTO client_contact_project_access (client_contact_id, project_id) VALUES ($1, $2)", [login, project]);
      const request = await id(
        `INSERT INTO client_portal_change_requests (cr_no, organization_team_id, client_id, project_id, title, description, priority, requester_contact_id, requester_name)
         VALUES ('CR-1', $1, $2, $3, 'Change', 'Please', 'medium', $4, 'Ann')`,
        [team, clientA, project, adminA]
      );
      const thread = await ensureThread(db, { teamId: team, projectId: project, clientId: clientA, context: { type: "change_request", ref_id: request }, userId: user } as never);
      const message = await id(
        "INSERT INTO client_portal_thread_messages (thread_id, author_side, author_name, body, visibility) VALUES ($1, 'internal', 'Sam', 'See this', 'client')",
        [thread]
      );
      await db.query("INSERT INTO client_portal_thread_message_attachments (message_id, file_id, file_name) VALUES ($1, $2, 'contract.pdf')", [message, file]);
      await saveClientSections(db, { teamId: team, clientId: clientA, actor: { ...actor, userId: user }, body: { files: false } });

      const open = (person: ClientSubject) => accessClientFile(person, { fileId: file, action: "preview" }).then(() => 200, error => error.status ?? error);
      const mia: ClientSubject = { ...subject(clientA, login), role: "member" };
      expect(await open(subject(clientA, adminA))).toBe(200);
      expect(await open(mia)).toBe(404);
      await db.query("UPDATE client_portal_change_requests SET requester_contact_id = $1 WHERE id = $2", [login, request]);
      expect(await open(mia)).toBe(200);
    });

    it("keeps a task's comments, but not its details, when the client does not get tasks", async () => {
      const login = (await one("SELECT client_user_id FROM client_contacts WHERE id = $1", [adminA])).client_user_id;
      await db.query("INSERT INTO client_user_organizations (client_user_id, client_id, team_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [login, clientA, team]);
      await saveClientSections(db, { teamId: team, clientId: clientA, actor: { ...actor, userId: user }, body: { tasks: false } });
      const call = async (handler: (req: never, res: never) => Promise<unknown>) => {
        const res = { code: 200, status(code: number) { this.code = code; return this; }, json() { return this; } };
        await handler({ clientUserId: login, clientId: clientA, organizationId: team, params: { id: task }, body: { comment: "Hello" } } as never, res as never);
        return res.code;
      };
      expect(await call(ClientPortalProjectsController.getTaskDetails as never)).toBe(404);
      expect(await call(ClientPortalProjectsController.getTaskComments as never)).toBe(200);
      expect(await call(ClientPortalProjectsController.addTaskComment as never)).toBe(200);
      await db.query("UPDATE client_portal_task_settings SET visibility = 'internal' WHERE task_id = $1", [task]);
      expect(await call(ClientPortalProjectsController.getTaskComments as never)).toBe(404);
    });

    it("saves one of the project's own phases as the current phase, whatever its name", async () => {
      await db.query("INSERT INTO project_phases (name, color_code, project_id) VALUES ('Übergabe & Go-live', '#70a6f3', $1)", [project]);
      const save = async (phase: string | null) => (await updateProjectOverview({ teamId: team, projectId: project, patch: { phase } })).phase;
      expect(await save("Übergabe & Go-live")).toBe("Übergabe & Go-live");
      await expect(save("Discovery")).rejects.toMatchObject({ status: 400 });
      expect(await save(null)).toBeNull();
    });

    it("does not write the old sharing back when a task is edited while the client changes", async () => {
      await db.query("BEGIN");
      await moveTo(clientB);
      const edit = updatePortalTask({ teamId: team, taskId: task, actor: { ...actor, userId: user }, userId: user, patch: { client_title: "New wording" } });
      await new Promise(resolve => setTimeout(resolve, 300)); // it is now waiting for the change of client
      await db.query("COMMIT");
      expect(await edit).toMatchObject({ visibility: "internal", client_title: "New wording" });
    });

    const share = () =>
      updatePortalTask({ teamId: team, taskId: task, actor: { ...actor, userId: user }, userId: user, patch: { visibility: "client" } });
    const pause = () => new Promise(resolve => setTimeout(resolve, 300));

    it("stops sharing a task that was being shared while it moved to another client's project", async () => {
      await db.query("UPDATE client_portal_task_settings SET visibility = 'internal' WHERE task_id = $1", [task]);
      const target = await anotherProject(clientB, "BET");
      const status = await statusIn(target);
      await db.query("BEGIN");
      await db.query("SELECT 1 FROM client_portal_task_settings WHERE task_id = $1 FOR UPDATE", [task]);
      const sharing = share();
      await pause(); // about to write the visibility
      const move = pool.query(MOVE_TASK, [target, status, task]);
      await pause();
      await db.query("COMMIT");
      await Promise.all([sharing, move]);
      expect(await one("SELECT project_id, visibility FROM client_portal_task_settings WHERE task_id = $1", [task]))
        .toEqual({ project_id: target, visibility: "internal" });
    });

    it("refuses to share a task that moved to another project in the meantime", async () => {
      const target = await anotherProject(clientB, "BET");
      const status = await statusIn(target);
      await db.query("BEGIN");
      await db.query(MOVE_TASK, [target, status, task]);
      const refused = expect(share()).rejects.toMatchObject({ code: "TASK_MOVED", status: 409 });
      await pause();
      await db.query("COMMIT");
      await refused;
      expect((await sharing()).task).toBe("internal");
    });

    it("does not save notes over ones that changed, also when the same client came back", async () => {
      const store = (patch: Record<string, unknown>) => updateProjectOverview({ teamId: team, projectId: project, patch });
      const before = (await sharing()).internal_notes;
      await moveTo(clientB);
      await moveTo(clientA);
      await expect(store({ internal_notes: "Old", expected_client_id: clientA, expected_internal_notes: before }))
        .rejects.toMatchObject({ code: "NOTES_CHANGED", status: 409 });
      const now = (await sharing()).internal_notes;
      expect(now).toContain("Made for Alpha");
      expect((await store({ internal_notes: "New", expected_internal_notes: now })).internal_notes).toContain("New");
    });

    it("lists a client's upload under that client when the project moved before it finished", async () => {
      const pending = await id(
        `INSERT INTO project_files (name, type, project_id, team_id, status, portal_visibility, uploaded_by_side, uploaded_by_contact_id)
         VALUES ('brief.pdf', 'pdf', $1, $2, 'pending', 'client', 'client', $3)`,
        [project, team, adminA]
      );
      await moveTo(clientB);
      const uploaded = await confirmPortalFile({
        teamId: team, projectId: project, fileId: pending, actor: { side: "client", name: "Ann" },
        uploader: { side: "client", contactId: adminA, clientId: clientA, name: "Ann" },
      } as never);
      expect(uploaded.visibility).toBe("internal");
      expect((notifyStaff as jest.Mock).mock.calls.at(-1)[0]).toMatchObject({
        clientId: clientA, projectId: null, body: "brief.pdf", url: `/worklenz/client-portal/clients/${clientA}`,
      });
      expect(await one("SELECT client_id, client_name FROM client_portal_audit_events WHERE target_id = $1", [pending]))
        .toEqual({ client_id: clientA, client_name: "Alpha Ltd" });
    });

    it("names the client an email belongs to only to somebody who may see that client", async () => {
      const { email } = await one("SELECT email FROM client_contacts WHERE id = $1", [adminA]);
      const add = (clientIds: string[] | null) =>
        addClient({
          teamId: team, invitedBy: user, actor: { ...actor, userId: user }, clientIds,
          body: { method: "existing_organization", organization_id: clientB, first_name: "Ann", email, role: "admin", project_ids: [] },
        } as never);
      const hidden = await add([clientB]).then(() => null, error => error);
      expect(hidden).toMatchObject({ code: "EMAIL_TAKEN", status: 409 });
      expect(JSON.stringify([hidden.message, hidden.details])).not.toMatch(new RegExp(`Alpha|${clientA}|${adminA}`));
      await expect(add([clientA, clientB])).rejects.toMatchObject({ code: "EMAIL_TAKEN", details: { clientId: clientA } });
      await expect(add(null)).rejects.toThrow(/Alpha/);
    });

    it("refuses an account owner whose project moved after the request was let in", async () => {
      const own = [clientA];
      const read = () => getProjectOverview(pool as never, team, project, own);
      const save = () => updateProjectOverview({ teamId: team, projectId: project, clientIds: own, patch: { client_summary: "From Alpha" } });
      const publish = () =>
        publishProjectUpdate({ teamId: team, projectId: project, authorUserId: user, authorName: "Sam", body: "From Alpha", clientIds: own });
      expect((await read()).client_id).toBe(clientA);

      const waiting = async () => {
        await db.query("BEGIN");
        await moveTo(clientB);
        const pending = save().then(() => null, error => error);
        await pause(); // it is now waiting for the change of client
        await db.query("COMMIT");
        return pending;
      };
      expect(await waiting()).toMatchObject({ status: 404 });
      await turnPortalOn();
      await expect(read()).rejects.toMatchObject({ status: 404 });
      await expect(publish()).rejects.toMatchObject({ status: 404 });
      expect((await sharing()).client_summary).toBe("");
      expect((await one("SELECT COUNT(*)::int AS n FROM project_client_updates WHERE project_id = $1", [project])).n).toBe(1);
    });

    it("refuses every change an account owner makes to a project that moved meanwhile", async () => {
      const milestone = (await one("SELECT id FROM client_portal_milestones WHERE project_id = $1", [project])).id;
      const version = await id(
        `INSERT INTO project_file_versions (file_id, version_no, storage_key, size, type, status, uploaded_by, uploaded_by_name)
         VALUES ($1, 2, 'key', 10, 'pdf', 'pending', $2, 'Sam')`,
        [file, user]
      );
      const staff = { teamId: team, userId: user, actor: { ...actor, userId: user }, clientIds: [clientA] };
      const changes: Record<string, () => Promise<unknown>> = {
        task: () => updatePortalTask({ ...staff, taskId: task, patch: { client_title: "From Alpha" } }),
        createMilestone: () => createMilestone({ ...staff, projectId: project, body: { name: "From Alpha", target_date: "2027-01-01" } }),
        updateMilestone: () => updateMilestone({ ...staff, milestoneId: milestone, body: { name: "From Alpha" } }),
        completeMilestone: () => completeMilestone({ ...staff, milestoneId: milestone }),
        deleteMilestone: () => deleteMilestone({ ...staff, milestoneId: milestone }),
        file: () => updatePortalFile({ ...staff, fileId: file, patch: { visibility: "client" } }),
        version: () => confirmFileVersion({ ...staff, fileId: file, versionId: version }),
        upload: () =>
          presignPortalFile({
            ...staff, projectId: project, uploader: { side: "team", userId: user, name: "Sam" },
            body: { filename: "a.pdf", size: 1, mime_type: "application/pdf" },
          }),
        portalOn: () => setProjectPortal({ ...staff, projectId: project, enabled: true }),
        portalOff: () => setProjectPortal({ ...staff, projectId: project, enabled: false }),
        approval: () =>
          createApproval({
            ...staff,
            body: { project_id: project, title: "From Alpha", approver_ids: [adminB], linked_item: { type: "freeform", name: "Item" } } as never,
          }),
      };

      await db.query("UPDATE project_client_settings SET milestone_source = 'manual' WHERE project_id = $1", [project]);
      // Every request waits for the change of client, as if it was let in just before.
      await turnPortalOn();
      await db.query("BEGIN");
      await db.query("SELECT 1 FROM projects WHERE id = $1 FOR UPDATE", [project]);
      const pending = Object.entries(changes).map(async ([name, change]) => [name, await change().then(() => "done", error => error.status ?? error)]);
      await pause();
      await moveTo(clientB);
      await db.query("COMMIT");
      const results = Object.fromEntries(await Promise.all(pending));
      expect(results).toEqual(Object.fromEntries(Object.keys(changes).map(name => [name, expect.any(Number)])));
      for (const status of Object.values(results)) expect([404, 409]).toContain(status);

      await turnPortalOn();
      const later: Record<string, unknown> = {};
      for (const [name, change] of Object.entries(changes)) later[name] = await change().then(() => "done", error => error.status ?? error);
      expect(later).toEqual(Object.fromEntries(Object.keys(changes).map(name => [name, 404])));

      expect(await sharing()).toMatchObject({ portal_enabled: true, task: "internal", file: "internal" });
      expect(await one("SELECT name, status FROM client_portal_milestones WHERE project_id = $1", [project])).toEqual({ name: "Launch", status: "upcoming" });
      expect((await one("SELECT COUNT(*)::int AS n FROM client_portal_approvals WHERE project_id = $1", [project])).n).toBe(0);
    });

    it("sends an account owner no data that was read after the project moved", async () => {
      const milestone = (await one("SELECT id FROM client_portal_milestones WHERE project_id = $1", [project])).id;
      const role = await id("INSERT INTO roles (name, team_id, default_role) VALUES ('Member', $1, TRUE)", [team]);
      const login = await id("INSERT INTO users (name, email, timezone_id) SELECT 'Olly Owner', $1, id FROM timezones LIMIT 1", [`${randomUUID()}@example.com`]);
      const member = await id("INSERT INTO team_members (team_id, user_id, role_id, active) VALUES ($1, $2, $3, TRUE)", [team, login, role]);
      await db.query("UPDATE clients SET account_owner_id = $1 WHERE id = $2", [member, clientA]);

      type Handler = (req: never, res: never) => Promise<unknown>;
      interface Call { method?: string; path: string; params: Record<string, string>; body?: unknown; handler: Handler; open?: boolean }
      // Runs the request as the account owner. The project moves right before the answer goes out, or before the handler starts.
      const send = (call: Call, move: "never" | "before the handler" | "before the answer") =>
        new Promise<{ status: number; body: unknown }>((resolve, reject) => {
          const req = {
            method: call.method ?? "GET", path: call.path, params: call.params, query: {}, body: call.body ?? {},
            user: { id: login, team_id: team, team_member_id: member, name: "Olly Owner", role_name: "Member" },
          };
          const res: any = { statusCode: 200, removeHeader: () => undefined };
          res.status = (code: number) => { res.statusCode = code; return res; };
          res.json = (answer: { body: unknown }) => { resolve({ status: res.statusCode, body: answer.body }); return res; };
          res.send = res.json;
          const run = async () => {
            if (move === "before the handler") await moveTo(clientB);
            const answer = res.json;
            if (move === "before the answer") res.json = (value: unknown) => { void moveTo(clientB).then(() => answer(value), reject); return res; };
            await call.handler(req as never, res as never);
          };
          (call.open ? run() : clientPortalStaffAccess(req as never, res, () => void run().catch(reject))).catch(reject);
        });

      const inProject = { projectId: project };
      const P = PortalProjectsController as unknown as Record<string, Handler>;
      const W = PortalWorkflowController as unknown as Record<string, Handler>;
      const calls: Record<string, Call> = {
        project: { path: `/v2/projects/${project}`, params: inProject, handler: P.get },
        milestones: { path: `/v2/projects/${project}/milestones`, params: inProject, handler: P.milestones },
        tasks: { path: `/v2/projects/${project}/tasks`, params: inProject, handler: P.tasks },
        files: { path: `/v2/projects/${project}/files`, params: inProject, handler: P.files },
        versions: { path: `/v2/files/${file}/versions`, params: { fileId: file }, handler: P.versions },
        "approval options": { path: `/v2/projects/${project}/approval-options`, params: inProject, handler: W.approvalOptions },
        "save a milestone": { method: "PUT", path: `/v2/milestones/${milestone}`, params: { milestoneId: milestone }, body: { name: "Kickoff" }, handler: P.updateMilestone },
        "save a file": { method: "PUT", path: `/v2/files/${file}`, params: { fileId: file }, body: { visibility: "internal" }, handler: P.updateFile },
        "save a task": { method: "PUT", path: `/v2/tasks/${task}`, params: { taskId: task }, body: { client_title: "Hi" }, handler: P.updateTask },
        // These routes are not behind the gate and check access themselves.
        "client team": { path: "", params: inProject, handler: P.access, open: true },
        "discussion options": { path: "", params: inProject, handler: W.threadOptions, open: true },
        download: { path: "", params: { fileId: file }, handler: P.download, open: true },
      };
      await db.query("UPDATE project_client_settings SET milestone_source = 'manual' WHERE project_id = $1", [project]);

      const statuses: Record<string, unknown> = {};
      for (const [name, call] of Object.entries(calls)) {
        await moveTo(clientA);
        const allowed = await send(call, "never");
        const refused = await send(call, call.open ? "before the handler" : "before the answer");
        await moveTo(clientA);
        const refusedEarly = await send(call, "before the handler");
        // A change that was already saved is answered as done, but without data.
        statuses[name] = [allowed.status, refused.status === 200 && refused.body === null ? "done, no data" : refused.status, refusedEarly.status];
      }
      expect(statuses).toEqual(
        Object.fromEntries(Object.entries(calls).map(([name, call]) => [name, [200, call.method ? "done, no data" : 404, 404]]))
      );

      // Every read passed its own check before the move, so only the last check can refuse this.
      await moveTo(clientA);
      const query = pool.query as (sql: string, params?: unknown[]) => Promise<unknown>;
      let answers = 0;
      const spy = jest.spyOn(pool, "query").mockImplementation((async (sql: string, params?: unknown[]) => {
        const result = await query(sql, params);
        if (!sql.includes("SELECT DISTINCT u.id, u.name, th.context_task_id")) return result;
        answers++;
        await pause(); // the other reads finish meanwhile
        await moveTo(clientB);
        return result;
      }) as never);
      const options = await send(calls["discussion options"], "never").finally(() => spy.mockRestore());
      expect([answers, options.status]).toEqual([1, 404]);

      // The link is made for whatever version is current at that moment.
      await moveTo(clientA);
      (createPresignedUrlWithClient as jest.Mock).mockImplementationOnce(async () => { await moveTo(clientB); return "https://storage.test/next-client"; });
      expect(await send(calls.download, "never")).toMatchObject({ status: 404 });
    });

    it("lets a project manager switch visibility only while they manage the item's project", async () => {
      const milestone = (await one("SELECT id FROM client_portal_milestones WHERE project_id = $1", [project])).id;
      await db.query("UPDATE project_client_settings SET milestone_source = 'manual' WHERE project_id = $1", [project]);
      const role = await id("INSERT INTO roles (name, team_id, default_role) VALUES ('Member', $1, TRUE)", [team]);
      const login = await id("INSERT INTO users (name, email, timezone_id) SELECT 'Mia Manager', $1, id FROM timezones LIMIT 1", [`${randomUUID()}@example.com`]);
      const member = await id("INSERT INTO team_members (team_id, user_id, role_id, active) VALUES ($1, $2, $3, TRUE)", [team, login, role]);
      const level = (key: string) =>
        db.query("UPDATE project_members SET project_access_level_id = (SELECT id FROM project_access_levels WHERE key = $1) WHERE team_member_id = $2", [key, member]);
      await db.query(
        `INSERT INTO project_members (team_member_id, project_access_level_id, project_id, role_id)
         SELECT $1, id, $2, $3 FROM project_access_levels WHERE key = 'PROJECT_MANAGER'`,
        [member, project, role]
      );

      const P = PortalProjectsController as unknown as Record<string, (req: never, res: never) => Promise<unknown>>;
      const send = (method: string, path: string, handler: string, body: unknown = {}, meanwhile?: () => Promise<unknown>) =>
        new Promise<number>((resolve, reject) => {
          const item = path.split("/")[2];
          const req = {
            method, path: `/v2${path}`, query: {}, body, params: { projectId: item, taskId: item, milestoneId: item, fileId: item },
            user: { id: login, team_id: team, team_member_id: member, name: "Mia Manager", role_name: "Member" },
          };
          const res: any = { statusCode: 200, removeHeader: () => undefined };
          res.status = (code: number) => { res.statusCode = code; return res; };
          res.json = () => { resolve(res.statusCode); return res; };
          res.send = res.json;
          const run = async () => { await meanwhile?.(); await P[handler](req as never, res as never); };
          clientPortalStaffAccess(req as never, res, () => void run().catch(reject)).catch(reject);
        });
      const shareTask = (visibility: string, meanwhile?: () => Promise<unknown>) => send("PUT", `/tasks/${task}`, "updateTask", { visibility }, meanwhile);

      for (const [path, handler] of [["", "get"], ["/tasks", "tasks"], ["/milestones", "milestones"], ["/files", "files"]]) {
        expect(await send("GET", `/projects/${project}${path}`, handler)).toBe(200);
      }
      expect(await shareTask("internal")).toBe(200);
      expect(await send("PUT", `/milestones/${milestone}`, "updateMilestone", { visibility: "internal" })).toBe(200);
      expect(await send("PUT", `/files/${file}`, "updateFile", { visibility: "internal" })).toBe(200);
      expect(await send("PUT", `/projects/${project}/portal`, "setPortal", { enabled: false })).toBe(200);
      expect(await sharing()).toMatchObject({ portal_enabled: false, task: "internal", milestone: "internal", file: "internal" });
      const events = await db.query("SELECT DISTINCT actor_name FROM client_portal_audit_events WHERE project_id = $1", [project]);
      expect(events.rows).toEqual([{ actor_name: "Mia Manager" }]);

      // Wording is not theirs to change, and an ordinary member switches nothing.
      expect(await send("PUT", `/tasks/${task}`, "updateTask", { visibility: "client", client_title: "Hi" })).toBe(403);
      await level("MEMBER");
      expect(await shareTask("client")).toBe(401);
      await level("PROJECT_MANAGER");

      // The project, or only the task, moves after the request was let in.
      expect(await send("PUT", `/projects/${project}/portal`, "setPortal", { enabled: true }, () => moveTo(clientB))).toBe(404);
      await moveTo(clientA);
      const elsewhere = await anotherProject(clientA, "ELSE");
      const status = await statusIn(elsewhere);
      expect(await shareTask("client", () => db.query(MOVE_TASK, [elsewhere, status, task]))).toBe(404);
      expect(await shareTask("client")).toBe(401);
      expect(await sharing()).toMatchObject({ portal_enabled: false, task: "internal" });

      // Without a client there is nobody to show anything to.
      await moveTo(null);
      expect(await send("GET", `/projects/${project}`, "get")).toBe(401);
    });

    it("does not name the next client's item when an account owner sends an old approval", async () => {
      const approval = (status: string, no: string) => id(
        `INSERT INTO client_portal_approvals
           (ref_no, organization_team_id, client_id, project_id, title, linked_type, linked_task_id, item_name, approver_contact_id, approver_name, status, created_by_name)
         VALUES ($1, $2, $3, $4, 'Sign off', 'task', $5, 'Shared title', $6, 'Ann', $7, 'Sam')`,
        [no, team, clientA, project, task, adminA, status]
      );
      const draft = await approval("draft", "AP-1");
      const approved = await approval("approved", "AP-2");
      const request = await id(
        `INSERT INTO client_portal_change_requests (cr_no, organization_team_id, client_id, project_id, title, description, requester_name, status)
         VALUES ('CR-1', $1, $2, $3, 'Change', 'Text', 'Ann', 'approved')`,
        [team, clientA, project]
      );
      await moveTo(clientB);

      const staff = { teamId: team, actor: { ...actor, userId: user }, clientIds: [clientA] };
      const refused = { code: "PROJECT_CLIENT_CHANGED", message: expect.not.stringContaining("Secret task") };
      await expect(sendApproval({ ...staff, approvalId: draft })).rejects.toMatchObject(refused);
      await expect(resubmitApproval({ ...staff, approvalId: approved })).rejects.toMatchObject(refused);
      await expect(sendApproval({ ...staff, clientIds: null, approvalId: draft })).rejects.toThrow(/Secret task/); // Owner or Admin
      await expect(
        convertChangeRequestToWork({ ...staff, id: request, userId: user, body: { mode: "link", task_id: task } } as never)
      ).rejects.toMatchObject({ status: 404 });
    });

    it("publishes an update to the current client only", async () => {
      const publish = () => publishProjectUpdate({ teamId: team, projectId: project, authorUserId: user, authorName: "Sam", body: "Hello" });
      const { id: updateId } = await publish();
      expect((await one("SELECT client_id FROM project_client_updates WHERE id = $1", [updateId])).client_id).toBe(clientA);
      await moveTo(clientB);
      await expect(publish()).rejects.toMatchObject({ code: "PORTAL_OFF" });
    });

    it("refuses text that was written for the previous client", async () => {
      const refused = { code: "PROJECT_CLIENT_CHANGED", status: 409 };
      const store = (patch: Record<string, unknown>) => updateProjectOverview({ teamId: team, projectId: project, patch });
      expect(await store({ client_summary: "Still Alpha", expected_client_id: clientA })).toMatchObject({ client_id: clientA });
      await moveTo(clientB);
      await turnPortalOn();
      await expect(store({ client_summary: "For Alpha", expected_client_id: clientA })).rejects.toMatchObject(refused);
      await expect(store({ internal_notes: "Old notes", expected_client_id: clientA })).rejects.toMatchObject(refused);
      await expect(
        publishProjectUpdate({ teamId: team, projectId: project, authorUserId: user, authorName: "Sam", body: "Hi", expectedClientId: clientA })
      ).rejects.toMatchObject(refused);
      expect(await sharing()).toMatchObject({ client_summary: "", internal_notes: expect.stringContaining("Still Alpha") });
    });

    it("links an unlinked project to one client when two people pick different ones", async () => {
      await moveTo(null);
      const link = (clientId: string) => withTransaction(tx => linkProjectToClient(tx, { teamId: team, projectId: project, clientId, actor }));
      const results = await Promise.allSettled([link(clientA), link(clientB)]);
      expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    });

    it("keeps notes editable when the moved summary takes them past the limit", async () => {
      await db.query("UPDATE project_client_settings SET internal_notes = $2 WHERE project_id = $1", [project, `<p>${"a".repeat(4000)}</p>`]);
      await moveTo(clientB);
      const { internal_notes: notes } = await sharing();
      const save = (value: string) => updateProjectOverview({ teamId: team, projectId: project, patch: { internal_notes: value } } as never);
      expect((await save(notes.replace("aaa", "bbb"))).internal_notes).toContain("bbb");
      await expect(save(`${notes}<p>more</p>`)).rejects.toThrow(/at most/);
    });
  });

  it("changes nothing when the client stays the same or a first client is set", async () => {
    await moveTo(clientA);
    expect(await sharing()).toMatchObject({ portal_enabled: true, task: "client", file: "client", people: 1 });
    expect(await audit()).toHaveLength(0);

    await moveTo(null);
    await db.query("UPDATE client_portal_task_settings SET visibility = 'client' WHERE task_id = $1", [task]);
    await moveTo(clientB);
    expect(await sharing()).toMatchObject({ task: "client" });
  });

  it("shows the new client none of the previous client's updates once the portal is on again", async () => {
    const before = await listClientProjects(db, subject(clientA, adminA));
    expect(before[0].latest_update?.body).toBe("For Alpha only");

    await moveTo(clientB);
    expect(await listClientProjects(db, subject(clientB, adminB))).toHaveLength(0);
    await turnPortalOn();
    expect((await getProjectOverview(db, team, project)).updates).toMatchObject([{ body: "For Alpha only" }]); // staff

    const [seen] = await listClientProjects(db, subject(clientB, adminB));
    expect(seen).toMatchObject({ id: project, summary: "", latest_update: null, shared_counts: { tasks: 0, files: 0 } });
    expect(await listRecentActivity(db, subject(clientB, adminB), [project])).toEqual([]);
    expect(await listClientProjects(db, subject(clientA, adminA))).toHaveLength(0);
  });

  it("shows the new client's account owner nothing that was written for the previous client", async () => {
    const role = await id("INSERT INTO roles (name, team_id, default_role) VALUES ('Member', $1, TRUE)", [team]);
    const member = await id("INSERT INTO team_members (team_id, user_id, role_id, active) VALUES ($1, $2, $3, TRUE)", [team, user, role]);
    await db.query("UPDATE clients SET account_owner_id = $1 WHERE id = $2", [member, clientB]);
    const scope = (isAdmin: boolean): DiscussionScope => ({
      isAdmin, isActiveMember: true, isGuest: false, teamId: team, userId: user, teamMemberId: member, kind: "member",
    });
    const approve = (clientId: string, refNo: string) =>
      db.query(
        `INSERT INTO client_portal_approvals (ref_no, organization_team_id, client_id, project_id, title, linked_type, item_name, approver_name, status, created_by_name)
         VALUES ($1, $2, $3, $4, $1, 'freeform', 'Item', 'Someone', 'awaiting', 'Sam')`,
        [refNo, team, clientId, project]
      );
    const request = (clientId: string, no: string) =>
      db.query(
        `INSERT INTO client_portal_change_requests (cr_no, organization_team_id, client_id, project_id, title, description, requester_name)
         VALUES ($1, $2, $3, $4, 'Change', 'Text', 'Someone')`,
        [no, team, clientId, project]
      );
    await approve(clientA, "AP-A");
    await request(clientA, "CR-A");
    await moveTo(clientB);
    await turnPortalOn();
    await approve(clientB, "AP-B");
    await request(clientB, "CR-B");

    const labels = async (isAdmin: boolean) => (await getContextOptions(db, scope(isAdmin), project)).approvals.map(option => option.label);
    expect(await labels(false)).toEqual(["AP-B · AP-B"]);
    expect((await labels(true)).sort()).toEqual(["AP-A · AP-A", "AP-B · AP-B"]);

    expect(await getPortalProjectStats(db, team, [clientB])).toMatchObject({ total: 1, awaiting_client_approval: 1, open_change_requests: 1 });
    expect(await getPortalProjectStats(db, team)).toMatchObject({ awaiting_client_approval: 2, open_change_requests: 2 });

    expect((await getProjectOverview(db, team, project, [clientB])).updates).toEqual([]);
    expect((await getProjectOverview(db, team, project)).updates).toMatchObject([{ body: "For Alpha only" }]);
  });

  it("offers an account owner nothing of the next client when the project moves while the options load", async () => {
    const role = await id("INSERT INTO roles (name, team_id, default_role) VALUES ('Member', $1, TRUE)", [team]);
    const member = await id("INSERT INTO team_members (team_id, user_id, role_id, active) VALUES ($1, $2, $3, TRUE)", [team, user, role]);
    await db.query("UPDATE clients SET account_owner_id = $1 WHERE id = $2", [member, clientA]);
    const scope: DiscussionScope = {
      isAdmin: false, isActiveMember: true, isGuest: false, teamId: team, userId: user, teamMemberId: member, kind: "member",
    };
    const shareWithBeta = async () => {
      await moveTo(clientB);
      await turnPortalOn();
      await db.query("UPDATE client_portal_task_settings SET visibility = 'client', client_title = 'For Beta' WHERE task_id = $1", [task]);
      await db.query("UPDATE project_files SET portal_visibility = 'client', first_shared_version = 1, name = 'For Beta' WHERE id = $1", [file]);
      await db.query("UPDATE client_contacts SET name = 'For Beta' WHERE client_id = $1", [clientB]);
    };
    // Moves the project just before the given query of the request, and counts the queries.
    const movingBefore = (step: number) => {
      const state = { count: 0 };
      const query = async (sql: string, params?: unknown[]) => {
        const current = state.count++;
        if (current === step) await shareWithBeta();
        return db.query(sql, params);
      };
      return { state, q: { query } as unknown as typeof db };
    };

    for (const load of [
      async (q: typeof db) => {
        const { tasks, files, approvals } = await getContextOptions(q, scope, project);
        return [...tasks, ...files, ...approvals].map(option => option.label);
      },
      async (q: typeof db) => (await getMentionOptions(q, scope, project)).map(option => option.name),
    ]) {
      const unmoved = movingBefore(-1);
      expect((await load(unmoved.q)).length).toBeGreaterThan(0);
      for (let step = 0; step < unmoved.state.count; step++) {
        await db.query("SAVEPOINT move");
        const seen = await load(movingBefore(step).q).catch(error => {
          expect(error).toMatchObject({ status: 404 });
          return [];
        });
        expect({ step, leaked: seen.filter(label => label.includes("For Beta")) }).toEqual({ step, leaked: [] });
        await db.query("ROLLBACK TO move");
      }
    }
  });

  it("fills in the client of an update that an older backend publishes", async () => {
    const row = await one(
      "INSERT INTO project_client_updates (project_id, team_id, author_name, body) VALUES ($1, $2, 'Sam', 'Hi') RETURNING client_id",
      [project, team]
    );
    expect(row.client_id).toBe(clientA);
  });

  it("gives an existing update to the client it was sent to, and to no one when that is unknown", async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const migration = require("../../database/pg-migrations/1796980000000_reset_portal_sharing_on_client_change.js");
    const migrate = async (direction: "up" | "down") => {
      const statements: string[] = [];
      await migration[direction]({ sql: (statement: string) => statements.push(statement) });
      for (const statement of statements) await db.query(statement);
    };
    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await migrate("down");

    const publish = async (body: string, notified: string | null) => {
      const update = await id("INSERT INTO project_client_updates (project_id, team_id, author_name, body) VALUES ($1, $2, 'Sam', $3)", [project, team, body]);
      if (notified) {
        await db.query(
          "INSERT INTO client_portal_notifications (client_id, organization_team_id, type, reference_id, title) VALUES ($1, $2, 'project_update', $3, 'New update')",
          [notified, team, update]
        );
      }
    };
    await publish("written for Alpha", clientA);
    await publish("unknown", null);
    await moveTo(clientB); // leaves nothing else behind: the old code had no trigger
    await publish("written for Beta", clientB);
    await migrate("up");

    const rows = (await db.query("SELECT body, client_id FROM project_client_updates WHERE project_id = $1", [project])).rows;
    expect(Object.fromEntries(rows.map(row => [row.body, row.client_id]))).toEqual({
      "For Alpha only": null, // inserted without a notification
      "written for Alpha": clientA,
      unknown: null,
      "written for Beta": clientB,
    });
  });

  it("knows whether changing the client would reset something, also while the portal is off", async () => {
    const hasSharing = async () => (await one(`SELECT ${PROJECT_HAS_SAVED_SHARING_SQL("$1::uuid")} AS ok`, [project])).ok;
    await db.query("UPDATE project_client_settings SET portal_enabled = FALSE WHERE project_id = $1", [project]);
    expect(await hasSharing()).toBe(true);

    await moveTo(clientB);
    expect(await hasSharing()).toBe(false);

    const shares: Array<[string, unknown[]]> = [
      ["UPDATE project_client_settings SET client_summary = '<p>Hi</p>' WHERE project_id = $1", [project]],
      ["UPDATE client_portal_task_settings SET visibility = 'client' WHERE task_id = $1", [task]],
      ["UPDATE client_portal_milestones SET visibility = 'client' WHERE project_id = $1", [project]],
      ["UPDATE project_files SET portal_visibility = 'client', first_shared_version = 1 WHERE id = $1", [file]],
      ["INSERT INTO client_contact_project_access (client_contact_id, project_id) VALUES ($1, $2)", [adminB, project]],
    ];
    for (const [sql, params] of shares) {
      await db.query("SAVEPOINT s");
      await db.query(sql, params);
      expect(await hasSharing()).toBe(true);
      await db.query("ROLLBACK TO s");
    }
  });

  it("gives each client their own discussion on the same item, and reuses it", async () => {
    const start = (clientId: string) => ensureThread(db, { teamId: team, projectId: project, clientId, context: { type: "task", ref_id: task }, userId: user });
    const first = await start(clientA);
    await moveTo(clientB);
    await db.query("UPDATE client_portal_task_settings SET visibility = 'client' WHERE task_id = $1", [task]);

    const second = await start(clientB);
    expect(second).not.toBe(first);
    expect(await start(clientB)).toBe(second);
  });

  it("no longer treats the previous client's admin as someone on the project", async () => {
    const canOpen = async (contactId: string) =>
      (await one(`SELECT ${CONTACT_CAN_OPEN_PROJECT_SQL("$1::uuid", "$2::uuid")} AS ok`, [contactId, project])).ok;
    expect(await canOpen(adminA)).toBe(true);
    await moveTo(clientB);
    expect(await canOpen(adminA)).toBe(false);
    expect(await canOpen(adminB)).toBe(true);
    expect(await activeProjectContacts(db, team, clientA, project)).toEqual([]);
  });

  it("survives deleting the client, and deleting the whole team", async () => {
    await db.query("SAVEPOINT s");
    await db.query("DELETE FROM clients WHERE id = $1", [clientA]);
    expect(await sharing()).toMatchObject(RESET);
    expect((await audit())[0].client_id).toBeNull();
    await db.query("ROLLBACK TO s");

    await db.query("DELETE FROM teams WHERE id = $1", [team]);
    expect(await one("SELECT 1 FROM projects WHERE id = $1", [project])).toBeUndefined();
  });

  describe("saving project settings", () => {
    it("keeps the client, whether its own name or its company name is sent", async () => {
      expect(await save({ client_name: "Alpha", client_id: clientA })).toBe(clientA);
      expect(await save({ client_name: "alpha" })).toBe(clientA);
      expect(await save({ client_name: "Alpha Ltd", client_id: clientA })).toBe(clientA);
      expect(await sharing()).toMatchObject({ portal_enabled: true, task: "client" });
    });

    it("moves to the picked client, records who did it, and creates no duplicate client", async () => {
      expect(await save({ client_name: "Beta Ltd", client_id: clientB })).toBe(clientB);
      expect(await sharing()).toMatchObject(RESET);
      expect((await audit())[0]).toMatchObject({ actor_user_id: user, actor_name: "Sam Staff" });
      expect((await one("SELECT COUNT(*)::int AS n FROM clients WHERE team_id = $1", [team])).n).toBe(2);
    });

    it("goes by the typed name when the id is left over from an earlier pick", async () => {
      expect(await save({ client_name: "Beta", client_id: clientA })).toBe(clientB);
      const created = await save({ client_name: "Gamma", client_id: clientA });
      expect([clientA, clientB]).not.toContain(created);
      expect(await save({ client_name: null, client_id: "" })).toBeNull();
    });

    it("never moves the project to a deleted client with the same name", async () => {
      for (let i = 0; i < 3; i++) {
        await db.query("INSERT INTO clients (name, team_id, deleted_at, created_at) VALUES ('Beta', $1, NOW(), NOW() - INTERVAL '1 year')", [team]);
      }
      expect(await save({ client_name: "Beta" })).toBe(clientB);
      await db.query("UPDATE clients SET deleted_at = NOW() WHERE id = $1", [clientB]);
      expect(await save({ client_name: "Beta" })).toBe(clientB); // already on it, so saving does not move it
    });
  });
});
