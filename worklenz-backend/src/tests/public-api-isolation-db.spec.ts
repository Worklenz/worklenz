process.env.WORKLENZ_DEPLOYMENT_MODE = "cloud";

import express, { NextFunction, Request, Response } from "express";
import { Server } from "http";
import { AddressInfo } from "net";
import { Pool } from "pg";
import db from "../config/db";
import { runPublicApiCleanup } from "../cron_jobs/public-api-cleanup-job";
import { publicApiIdempotency } from "../public-api/idempotency";
import { createApiKey } from "../public-api/keys";
import { checkPublicApiRateLimit } from "../public-api/rate-limit";
import publicApiRouter from "../public-api/router";

/**
 * Real PostgreSQL isolation & concurrency suite for Public API (/v1).
 *
 * Expects TEST_PUBLIC_API_DATABASE_URL pointing at a disposable PostgreSQL database
 * initialized with the core Worklenz schema (database/sql/*) and all pg-migrations.
 * Skipped automatically when TEST_PUBLIC_API_DATABASE_URL is not set.
 */
const integration = process.env.TEST_PUBLIC_API_DATABASE_URL ? describe : describe.skip;

integration("Public API (/v1) real PostgreSQL isolation and concurrency", () => {
  let pool: Pool;
  let server: Server;
  let baseUrl: string;
  let idempotencyHits = 0;

  let ownerId: string;
  let memberId: string;
  let readOnlyMemberId: string;
  let teamLeadId: string;
  let teamAId: string;
  let teamBId: string;
  let orgId: string;
  let projectA1Id: string;
  let projectA2Id: string;
  let projectB1Id: string;
  let restrictedProjectAId: string;
  let statusA1Id: string;
  let statusA1DoneId: string;
  let statusA2Id: string;
  let statusB1Id: string;
  let priorityId: string;
  let ownerTmAId: string;
  let memberTmAId: string;
  let ownerTmBId: string;
  let templateAId: string;
  let templateBId: string;
  let taskA1Id: string;
  let taskA2Id: string;
  let taskB1Id: string;
  let restrictedTaskAId: string;
  let clientAId: string;
  let clientBId: string;
  let ownerKeyA: string;
  let ownerKeyAId: string;
  let ownerWriteKeyA: string;
  let memberKeyA: string;
  let memberWriteKeyA: string;
  let readOnlyWriteKeyA: string;
  let teamLeadWriteKeyA: string;

  const origQuery = db.query;
  const origPool = db.pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.TEST_PUBLIC_API_DATABASE_URL });
    (db as any).query = pool.query.bind(pool);
    (db as any).pool = pool;

    // Look up seeded system IDs from the real Worklenz schema.
    const timezoneId = (await pool.query(`SELECT id FROM timezones LIMIT 1`)).rows[0].id;
    const projStatus = (await pool.query(`SELECT id FROM sys_project_statuses ORDER BY sort_order LIMIT 1`)).rows[0].id;
    const taskPriority = (await pool.query(`SELECT id FROM task_priorities ORDER BY value LIMIT 1`)).rows[0].id;
    priorityId = taskPriority;
    const todoCat = (await pool.query(`SELECT id FROM sys_task_status_categories WHERE is_todo = TRUE LIMIT 1`)).rows[0].id;
    const doneCat = (await pool.query(`SELECT id FROM sys_task_status_categories WHERE is_done = TRUE LIMIT 1`)).rows[0].id;
    const memberAccess = (await pool.query(`SELECT id FROM project_access_levels WHERE key = 'MEMBER' LIMIT 1`)).rows[0].id;

    // Seed owner in TWO teams (A and B), with active_team = B!
    ownerId = (await pool.query(
      `INSERT INTO users (name, email, password, timezone_id) VALUES ('Owner User', 'owner-iso@example.com', 'hash', $1) RETURNING id`,
      [timezoneId]
    )).rows[0].id;
    memberId = (await pool.query(
      `INSERT INTO users (name, email, password, timezone_id) VALUES ('Limited Member', 'member-iso@example.com', 'hash', $1) RETURNING id`,
      [timezoneId]
    )).rows[0].id;
    readOnlyMemberId = (await pool.query(
      `INSERT INTO users (name, email, password, timezone_id) VALUES ('ReadOnly Member', 'readonly-iso@example.com', 'hash', $1) RETURNING id`,
      [timezoneId]
    )).rows[0].id;
    teamLeadId = (await pool.query(
      `INSERT INTO users (name, email, password, timezone_id) VALUES ('Team Lead User', 'teamlead-iso@example.com', 'hash', $1) RETURNING id`,
      [timezoneId]
    )).rows[0].id;

    orgId = (await pool.query(
      `INSERT INTO organizations (user_id, organization_name) VALUES ($1, 'Iso Org') RETURNING id`,
      [ownerId]
    )).rows[0].id;

    teamAId = (await pool.query(
      `INSERT INTO teams (name, user_id, organization_id) VALUES ('Team Alpha', $1, $2) RETURNING id`,
      [ownerId, orgId]
    )).rows[0].id;
    teamBId = (await pool.query(
      `INSERT INTO teams (name, user_id, organization_id) VALUES ('Team Beta', $1, $2) RETURNING id`,
      [ownerId, orgId]
    )).rows[0].id;

    // Roles in Worklenz are per-team.
    const ensureRole = async (teamId: string, name: string, owner: boolean, adminRole: boolean) => {
      const existing = await pool.query(
        `SELECT id FROM roles WHERE team_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
        [teamId, name]
      );
      if (existing.rows[0]) return existing.rows[0].id as string;
      return (await pool.query(
        `INSERT INTO roles (name, team_id, owner, admin_role, default_role)
         VALUES ($1, $2, $3, $4, FALSE) RETURNING id`,
        [name, teamId, owner, adminRole]
      )).rows[0].id as string;
    };

    const ownerRoleA = await ensureRole(teamAId, "Owner", true, true);
    const memberRoleA = await ensureRole(teamAId, "Member", false, false);
    // New teams store Team Lead with admin_role = TRUE!
    const teamLeadRoleA = await ensureRole(teamAId, "Team Lead", false, true);
    const ownerRoleB = await ensureRole(teamBId, "Owner", true, true);

    // Ensure Owner role is marked default_role if none exists for create_project()
    await pool.query(
      `UPDATE roles SET default_role = TRUE WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM roles WHERE team_id = $2 AND default_role = TRUE)`,
      [memberRoleA, teamAId]
    );

    // Set owner's ACTIVE team to Team B — a key bound to Team A must STILL stay in Team A!
    await pool.query(`UPDATE users SET active_team = $2 WHERE id = $1`, [ownerId, teamBId]);
    await pool.query(`UPDATE users SET active_team = $2 WHERE id = $1`, [memberId, teamAId]);
    await pool.query(`UPDATE users SET active_team = $2 WHERE id = $1`, [readOnlyMemberId, teamAId]);
    await pool.query(`UPDATE users SET active_team = $2 WHERE id = $1`, [teamLeadId, teamAId]);

    const ownerTmA = (await pool.query(
      `INSERT INTO team_members (user_id, team_id, role_id, active) VALUES ($1, $2, $3, TRUE) RETURNING id`,
      [ownerId, teamAId, ownerRoleA]
    )).rows[0].id;
    ownerTmAId = ownerTmA;
    ownerTmBId = (await pool.query(
      `INSERT INTO team_members (user_id, team_id, role_id, active) VALUES ($1, $2, $3, TRUE) RETURNING id`,
      [ownerId, teamBId, ownerRoleB]
    )).rows[0].id;
    const memberTmA = (await pool.query(
      `INSERT INTO team_members (user_id, team_id, role_id, active) VALUES ($1, $2, $3, TRUE) RETURNING id`,
      [memberId, teamAId, memberRoleA]
    )).rows[0].id;
    memberTmAId = memberTmA;
    const readOnlyTmA = (await pool.query(
      `INSERT INTO team_members (user_id, team_id, role_id, active, is_read_only) VALUES ($1, $2, $3, TRUE, TRUE) RETURNING id`,
      [readOnlyMemberId, teamAId, memberRoleA]
    )).rows[0].id;
    const teamLeadTmA = (await pool.query(
      `INSERT INTO team_members (user_id, team_id, role_id, active) VALUES ($1, $2, $3, TRUE) RETURNING id`,
      [teamLeadId, teamAId, teamLeadRoleA]
    )).rows[0].id;

    clientAId = (await pool.query(
      `INSERT INTO clients (name, team_id, status) VALUES ('Client Alpha', $1, 'active') RETURNING id`,
      [teamAId]
    )).rows[0].id;
    clientBId = (await pool.query(
      `INSERT INTO clients (name, team_id, status) VALUES ('Client Beta', $1, 'active') RETURNING id`,
      [teamBId]
    )).rows[0].id;

    projectA1Id = (await pool.query(
      `INSERT INTO projects (name, key, team_id, owner_id, status_id, client_id)
       VALUES ('Alpha Visible', 'ALV', $1, $2, $3, $4) RETURNING id`,
      [teamAId, ownerId, projStatus, clientAId]
    )).rows[0].id;
    projectA2Id = (await pool.query(
      `INSERT INTO projects (name, key, team_id, owner_id, status_id, client_id, restrict_tasks_to_assignee)
       VALUES ('Alpha Hidden', 'ALH', $1, $2, $3, $4, FALSE) RETURNING id`,
      [teamAId, ownerId, projStatus, clientAId]
    )).rows[0].id;
    restrictedProjectAId = (await pool.query(
      `INSERT INTO projects (name, key, team_id, owner_id, status_id, client_id, restrict_task_creation)
       VALUES ('Alpha Restricted', 'ALR', $1, $2, $3, $4, TRUE) RETURNING id`,
      [teamAId, ownerId, projStatus, clientAId]
    )).rows[0].id;
    projectB1Id = (await pool.query(
      `INSERT INTO projects (name, key, team_id, owner_id, status_id, client_id)
       VALUES ('Beta Secret', 'BTS', $1, $2, $3, $4) RETURNING id`,
      [teamBId, ownerId, projStatus, clientBId]
    )).rows[0].id;

    // Give org a Business plan subscription so restrict_task_creation is active.
    await pool.query(
      `INSERT INTO subscriptions (organization_id, user_id, team_id, status, plan_type, active)
       SELECT $1, $2, $3, 'active', 'BUSINESS', TRUE
        WHERE EXISTS (
          SELECT 1 FROM information_schema.columns
           WHERE table_name = 'subscriptions' AND column_name = 'organization_id'
        )`,
      [orgId, ownerId, teamAId]
    ).catch(() => {});
    // Also mark organization subscription_status if column exists (best-effort across schema revisions).
    await pool.query(
      `UPDATE teams SET subscription_status = 'active', active_plan = 'BUSINESS' WHERE id = $1`,
      [teamAId]
    ).catch(() => {});

    // Add owner to all Team A projects; limited member & read-only member to projectA1 & restrictedProjectA;
    // Team Lead ONLY to projectA1 (NOT projectA2).
    await pool.query(
      `INSERT INTO project_members (project_id, team_member_id, role_id, project_access_level_id)
       VALUES ($1, $2, $7, $3),
              ($4, $2, $7, $3),
              ($9, $2, $7, $3),
              ($5, $6, $8, $3),
              ($9, $6, $8, $3),
              ($1, $10, $8, $3),
              ($1, $11, $12, $3)`,
      [
        projectA1Id,
        ownerTmA,
        memberAccess,
        projectA2Id,
        projectA1Id,
        memberTmA,
        ownerRoleA,
        memberRoleA,
        restrictedProjectAId,
        readOnlyTmA,
        teamLeadTmA,
        teamLeadRoleA,
      ]
    );

    const statusA1 = (await pool.query(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id, sort_order)
       VALUES ('To Do A1', $1, $2, $3, 0) RETURNING id`,
      [projectA1Id, teamAId, todoCat]
    )).rows[0].id;
    statusA1Id = statusA1;
    statusA1DoneId = (await pool.query(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id, sort_order)
       VALUES ('Done A1', $1, $2, $3, 1) RETURNING id`,
      [projectA1Id, teamAId, doneCat]
    )).rows[0].id;
    const statusA2 = (await pool.query(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id, sort_order)
       VALUES ('To Do A2', $1, $2, $3, 0) RETURNING id`,
      [projectA2Id, teamAId, todoCat]
    )).rows[0].id;
    statusA2Id = statusA2;
    const statusRestricted = (await pool.query(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id, sort_order)
       VALUES ('To Do Restricted', $1, $2, $3, 0) RETURNING id`,
      [restrictedProjectAId, teamAId, todoCat]
    )).rows[0].id;
    const statusB1 = (await pool.query(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id, sort_order)
       VALUES ('To Do B1', $1, $2, $3, 0) RETURNING id`,
      [projectB1Id, teamBId, todoCat]
    )).rows[0].id;
    statusB1Id = statusB1;

    // Custom templates in Team A and Team B
    templateAId = (await pool.query(
      `INSERT INTO custom_project_templates (name, team_id, color_code, scope)
       VALUES ('Alpha Template', $1, '#1890ff', 'team') RETURNING id`,
      [teamAId]
    )).rows[0].id;
    templateBId = (await pool.query(
      `INSERT INTO custom_project_templates (name, team_id, color_code, scope)
       VALUES ('Beta Secret Template', $1, '#ff4d4f', 'team') RETURNING id`,
      [teamBId]
    )).rows[0].id;

    taskA1Id = (await pool.query(
      `INSERT INTO tasks (name, task_no, project_id, status_id, priority_id, reporter_id)
       VALUES ('Task Alpha 1', 1, $1, $2, $3, $4) RETURNING id`,
      [projectA1Id, statusA1, taskPriority, ownerId]
    )).rows[0].id;
    taskA2Id = (await pool.query(
      `INSERT INTO tasks (name, task_no, project_id, status_id, priority_id, reporter_id)
       VALUES ('Task Alpha 2', 2, $1, $2, $3, $4) RETURNING id`,
      [projectA2Id, statusA2, taskPriority, ownerId]
    )).rows[0].id;
    restrictedTaskAId = (await pool.query(
      `INSERT INTO tasks (name, task_no, project_id, status_id, priority_id, reporter_id)
       VALUES ('Task Restricted', 1, $1, $2, $3, $4) RETURNING id`,
      [restrictedProjectAId, statusRestricted, taskPriority, ownerId]
    )).rows[0].id;
    taskB1Id = (await pool.query(
      `INSERT INTO tasks (name, task_no, project_id, status_id, priority_id, reporter_id)
       VALUES ('Task Beta Secret', 1, $1, $2, $3, $4) RETURNING id`,
      [projectB1Id, statusB1, taskPriority, ownerId]
    )).rows[0].id;

    await pool.query(
      `INSERT INTO task_work_log (task_id, user_id, time_spent, description)
       VALUES ($1, $2, 1800, 'Owner A1'), ($3, $4, 900, 'Member A1'), ($5, $2, 3600, 'Owner B1 Secret')`,
      [taskA1Id, ownerId, taskA1Id, memberId, taskB1Id]
    );

    const createdOwnerKey = await createApiKey({
      teamId: teamAId,
      organizationId: orgId,
      userId: ownerId,
      name: "Owner Team A Key",
      scopes: ["read", "write"],
      expiresAt: null,
    });
    ownerKeyA = createdOwnerKey.key;
    ownerKeyAId = createdOwnerKey.id;

    ownerWriteKeyA = (await createApiKey({
      teamId: teamAId,
      organizationId: orgId,
      userId: ownerId,
      name: "Owner Write Key",
      scopes: ["read", "write"],
      expiresAt: null,
    })).key;

    const createdMemberKey = await createApiKey({
      teamId: teamAId,
      organizationId: orgId,
      userId: memberId,
      name: "Member Team A Key",
      scopes: ["read"],
      expiresAt: null,
    });
    memberKeyA = createdMemberKey.key;

    memberWriteKeyA = (await createApiKey({
      teamId: teamAId,
      organizationId: orgId,
      userId: memberId,
      name: "Member Write Key",
      scopes: ["read", "write"],
      expiresAt: null,
    })).key;

    readOnlyWriteKeyA = (await createApiKey({
      teamId: teamAId,
      organizationId: orgId,
      userId: readOnlyMemberId,
      name: "ReadOnly Write Key",
      scopes: ["read", "write"],
      expiresAt: null,
    })).key;

    teamLeadWriteKeyA = (await createApiKey({
      teamId: teamAId,
      organizationId: orgId,
      userId: teamLeadId,
      name: "Team Lead Write Key",
      scopes: ["read", "write"],
      expiresAt: null,
    })).key;

    const app = express();
    app.use(express.json());
    app.use("/v1", publicApiRouter);
    app.post(
      "/test-idem",
      (req: Request, _res: Response, next: NextFunction) => {
        (req as any).publicApiAuth = {
          apiKeyId: ownerKeyAId,
          userId: ownerId,
          teamId: teamAId,
          organizationId: orgId,
          scopes: ["read", "write"],
          keyName: "Owner Team A Key",
          keyPrefix: "wlz_pat_test",
        };
        next();
      },
      publicApiIdempotency,
      async (_req: Request, res: Response) => {
        idempotencyHits++;
        await new Promise((r) => setTimeout(r, 80));
        return res.status(201).json({ created: true, hit: idempotencyHits });
      }
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });

  // The tests share a few keys, and together they write more than one key may in a minute.
  beforeEach(() => pool.query(`DELETE FROM public_api_rate_counters`));

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    (db as any).query = origQuery;
    (db as any).pool = origPool;
    if (pool) await pool.end();
  });

  const get = (path: string, key: string) =>
    fetch(`${baseUrl}${path}`, { headers: { authorization: `Bearer ${key}` } });

  it("isolates Team A key from Team B data on EVERY endpoint even while active_team = Team B", async () => {
    const me = await (await get("/v1/me", ownerKeyA)).json();
    expect(me.team.id).toBe(teamAId);

    // Ensure users.active_team was NOT mutated!
    const activeTeamRow = (await pool.query(`SELECT active_team FROM users WHERE id = $1`, [ownerId])).rows[0];
    expect(activeTeamRow.active_team).toBe(teamBId);

    const projects = await (await get("/v1/projects", ownerKeyA)).json();
    const projectIds = projects.data.map((p: any) => p.id);
    expect(projectIds).toContain(projectA1Id);
    expect(projectIds).toContain(projectA2Id);
    expect(projectIds).not.toContain(projectB1Id);

    const statusesB = await get(`/v1/projects/${projectB1Id}/statuses`, ownerKeyA);
    expect(statusesB.status).toBe(404);

    const clients = await (await get("/v1/clients", ownerKeyA)).json();
    expect(clients.data.map((c: any) => c.id)).toEqual([clientAId]);

    const membersRes = await get("/v1/members", ownerKeyA);
    expect(membersRes.status).toBe(200);
    const members = await membersRes.json();
    const memberUserIds = members.data.map((m: any) => m.user_id);
    expect(memberUserIds).toContain(ownerId);
    expect(memberUserIds).toContain(memberId);
    expect(memberUserIds).toContain(readOnlyMemberId);
    expect(memberUserIds).toContain(teamLeadId);
    expect(members.data).toHaveLength(4);

    const membersB = await get(`/v1/members?project_id=${projectB1Id}`, ownerKeyA);
    expect(membersB.status).toBe(404);

    const tasks = await (await get("/v1/tasks", ownerKeyA)).json();
    const taskIds = tasks.data.map((t: any) => t.id);
    expect(taskIds).toContain(taskA1Id);
    expect(taskIds).toContain(taskA2Id);
    expect(taskIds).not.toContain(taskB1Id);

    // Every filter on its own, as an owner: each builds a different set of SQL parameters.
    for (const [path, filters] of [
      ["tasks", [`project_id=${projectA1Id}`, "include_archived=true", "updated_since=2020-01-01T00:00:00Z", "completed_since=2020-01-01T00:00:00Z"]],
      ["time-logs", [`project_id=${projectA1Id}`, `task_id=${taskA1Id}`, `user_id=${ownerId}`, "date_from=2020-01-01"]],
      ["projects", ["include_archived=true", "search=alpha"]],
      ["members", [`project_id=${projectA1Id}`, "search=owner"]],
      ["clients", ["search=alpha"]],
    ] as const) {
      for (const filter of filters) {
        const url = `/v1/${path}?${filter}`;
        expect({ url, status: (await get(url, ownerKeyA)).status }).toEqual({ url, status: 200 });
      }
    }

    const tasksB = await get(`/v1/tasks?project_id=${projectB1Id}`, ownerKeyA);
    expect(tasksB.status).toBe(404);

    const logs = await (await get("/v1/time-logs", ownerKeyA)).json();
    expect(logs.data.some((l: any) => l.description === "Owner B1 Secret")).toBe(false);
    expect(logs.data.some((l: any) => l.description === "Owner A1")).toBe(true);

    const logsB = await get(`/v1/time-logs?task_id=${taskB1Id}`, ownerKeyA);
    expect(logsB.status).toBe(404);

    const templates = await (await get("/v1/project-templates", ownerKeyA)).json();
    expect(templates.data).toEqual([{ id: templateAId, name: "Alpha Template" }]);
    // A Team Lead's role has admin_role = TRUE, but only owners and admins may use templates.
    expect((await get("/v1/project-templates", memberKeyA)).status).toBe(403);
    expect((await get("/v1/project-templates", teamLeadWriteKeyA)).status).toBe(403);

    const priorities = await (await get("/v1/priorities", memberKeyA)).json();
    expect(priorities.data.map((p: any) => p.name)).toEqual(expect.arrayContaining(["Low", "Medium", "High"]));

    // Confirm active_team is STILL Team B after all requests!
    const activeTeamAfter = (await pool.query(`SELECT active_team FROM users WHERE id = $1`, [ownerId])).rows[0];
    expect(activeTeamAfter.active_team).toBe(teamBId);
  });

  it("restricts a limited member to assigned projects, their tasks, and own time logs", async () => {
    const projects = await (await get("/v1/projects", memberKeyA)).json();
    expect(projects.data.map((p: any) => p.id).sort()).toEqual([projectA1Id, restrictedProjectAId].sort());

    expect((await get(`/v1/projects/${projectA2Id}/statuses`, memberKeyA)).status).toBe(404);
    expect((await get(`/v1/projects/${projectA1Id}/statuses`, memberKeyA)).status).toBe(200);

    const tasks = await (await get("/v1/tasks", memberKeyA)).json();
    expect(tasks.data.map((t: any) => t.id).sort()).toEqual([taskA1Id, restrictedTaskAId].sort());

    const logs = await (await get("/v1/time-logs", memberKeyA)).json();
    expect(logs.data.map((l: any) => l.description)).toEqual(["Member A1"]);
  });

  it("pages through rows that share one microsecond timestamp without skipping or repeating any", async () => {
    const at = "2031-03-04T05:06:07.123456Z";
    const status = (await pool.query(`SELECT status_id, priority_id FROM tasks WHERE id = $1`, [taskA1Id])).rows[0];
    const ids: Record<string, string[]> = {};
    const insert = async (name: string, sql: string, params: unknown[]) => {
      ids[name] = (await pool.query(sql, params)).rows.map((r) => r.id).sort();
      expect(ids[name]).toHaveLength(7);
    };
    await insert("projects",
      `INSERT INTO projects (name, key, team_id, owner_id, status_id, created_at, updated_at)
       SELECT 'Paging ' || n, 'PG' || n, team_id, owner_id, status_id, $2, $2
         FROM projects, generate_series(1, 7) n WHERE id = $1 RETURNING id`, [projectA1Id, at]);
    await insert("clients",
      `INSERT INTO clients (name, team_id, status, created_at)
       SELECT 'Paging ' || n, $1, 'active', $2 FROM generate_series(1, 7) n RETURNING id`, [teamAId, at]);
    await insert("tasks",
      `INSERT INTO tasks (name, task_no, project_id, status_id, priority_id, reporter_id, sort_order, created_at, updated_at)
       SELECT 'Paging ' || n, 100 + n, $1, $2, $3, $4, 100 + n, $5, $5 FROM generate_series(1, 7) n RETURNING id`,
      [projectA1Id, status.status_id, status.priority_id, ownerId, at]);
    await insert("time-logs",
      `INSERT INTO task_work_log (task_id, user_id, time_spent, description, created_at)
       SELECT $1, $2, 60, 'Paging ' || n, $3 FROM generate_series(1, 7) n RETURNING id`, [taskA1Id, ownerId, at]);
    await insert("members",
      `WITH u AS (
         INSERT INTO users (name, email, password, timezone_id)
         SELECT 'Paging ' || n, 'paging-' || n || '@example.com', 'hash', (SELECT id FROM timezones LIMIT 1)
           FROM generate_series(1, 7) n RETURNING id)
       INSERT INTO team_members (user_id, team_id, role_id, active, created_at)
       SELECT u.id, $1, (SELECT id FROM roles WHERE team_id = $1 AND name = 'Member'), TRUE, $2 FROM u RETURNING id`,
      [teamAId, at]);

    for (const [name, query] of [
      ["projects", "search=Paging"],
      ["clients", "search=Paging"],
      ["members", "search=Paging"],
      ["tasks", "search=Paging"],
      ["tasks", "search=Paging&updated_since=2031-01-01T00:00:00Z"],
      ["time-logs", `task_id=${taskA1Id}&date_from=2031-03-04`],
    ]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 10; i++) {
        const page: any = await (await get(
          `/v1/${name}?limit=2&${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, ownerKeyA
        )).json();
        seen.push(...page.data.map((r: any) => r.id));
        cursor = page.next_cursor;
        if (!cursor) break;
      }
      expect({ name, ids: seen.sort() }).toEqual({ name, ids: ids[name] });
    }
  });

  it("replays instead of repeating the work when the first client disconnects", async () => {
    idempotencyHits = 0;
    const send = (signal?: AbortSignal) =>
      fetch(`${baseUrl}/test-idem`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "aborted-key" },
        body: JSON.stringify({ name: "Aborted" }),
        signal,
      });
    const until = async (done: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 500 && !(await done()); i++) await new Promise((r) => setTimeout(r, 10));
    };
    // The handler takes 80 ms, so this client leaves while it is still working.
    const client = new AbortController();
    const first = expect(send(client.signal)).rejects.toThrow();
    await until(() => idempotencyHits === 1);
    client.abort();
    await first;
    await until(async () => (await pool.query(
      `SELECT 1 FROM public_api_idempotency_keys WHERE idempotency_key = 'aborted-key' AND status_code IS NOT NULL`
    )).rows.length === 1);

    const retry = await send();
    expect(retry.status).toBe(201);
    expect(retry.headers.get("x-idempotency-replayed")).toBe("true");
    expect(await retry.json()).toEqual({ created: true, hit: 1 });
    expect(idempotencyHits).toBe(1);
  });

  it("returns and finds the real text of names the app stores HTML-escaped", async () => {
    const created = await sendJson("POST", "/v1/tasks", memberWriteKeyA, {
      project_id: projectA1Id,
      name: "R&D <plan 100%",
      description: "Line one\nLine two",
    });
    expect(created.status).toBe(201);
    const task = await created.json();
    expect(task.name).toBe("R&D <plan 100%");
    expect(task.description).toBe("Line one<br />Line two");
    const stored = await pool.query(`SELECT name FROM tasks WHERE id = $1`, [task.id]);
    expect(stored.rows[0].name).toBe("R&amp;D &lt;plan 100%");

    const search = async (term: string) =>
      (await (await get(`/v1/tasks?search=${encodeURIComponent(term)}`, ownerKeyA)).json()).data.map((t: any) => t.id);
    expect(await search("R&D <plan")).toEqual([task.id]);
    expect(await search("100%")).toEqual([task.id]);
    expect(await search("1%0")).toEqual([]);

    const tooLong = await sendJson("POST", `/v1/tasks/${task.id}/comments`, memberWriteKeyA, { content: "&".repeat(4000) });
    expect(tooLong.status).toBe(400);
    const comment = await sendJson("POST", `/v1/tasks/${task.id}/comments`, memberWriteKeyA, { content: "One & two\nthree" });
    expect((await comment.json()).content).toBe("One & two\nthree");
    const row = await pool.query(
      `SELECT text_content FROM task_comment_contents WHERE comment_id IN (SELECT id FROM task_comments WHERE task_id = $1)`, [task.id]);
    expect(row.rows[0].text_content).toBe("One &amp; two<br>three");
  });

  it("refuses a project key that is already used and creates nothing", async () => {
    const count = async () => (await pool.query(`SELECT COUNT(*)::int AS n FROM projects WHERE team_id = $1`, [teamAId])).rows[0].n;
    const before = await count();
    const res = await sendJson("POST", "/v1/projects", ownerKeyA, { name: "Key clash", key: "alv" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toContain("ALV");
    expect((await sendJson("POST", "/v1/projects", ownerKeyA, { name: "Bad key", key: "a-b" })).status).toBe(400);
    expect(await count()).toBe(before);
  });

  it("strictly caps concurrent fixed-window rate limit admissions on real PostgreSQL", async () => {
    const fixedNow = Date.UTC(2030, 0, 1, 12, 0, 0);
    const auth = {
      apiKeyId: ownerKeyAId,
      userId: ownerId,
      teamId: teamAId,
      organizationId: orgId,
      scopes: ["read", "write"] as ("read" | "write")[],
      keyName: "Burst Key",
      keyPrefix: "wlz_pat_test",
    };

    const results = await Promise.all(
      Array.from({ length: 80 }, () => checkPublicApiRateLimit(auth, "business", false, fixedNow))
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(60);
    expect(results.filter((r) => !r.allowed)).toHaveLength(20);
  });

  it("runs concurrent duplicate POST idempotency requests exactly once and replays after finish", async () => {
    idempotencyHits = 0;
    const send = () =>
      fetch(`${baseUrl}/test-idem`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "concurrent-key-1" },
        body: JSON.stringify({ name: "Single" }),
      });

    const burst = await Promise.all([send(), send(), send(), send(), send()]);
    const statuses = burst.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    expect(idempotencyHits).toBe(1);

    await new Promise((r) => setTimeout(r, 100));

    const replay = await send();
    expect(replay.status).toBe(201);
    expect(replay.headers.get("x-idempotency-replayed")).toBe("true");
    expect(await replay.json()).toEqual({ created: true, hit: 1 });
    expect(idempotencyHits).toBe(1);

    const diffBody = await fetch(`${baseUrl}/test-idem`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "concurrent-key-1" },
      body: JSON.stringify({ name: "Different" }),
    });
    expect(diffBody.status).toBe(409);
  });

  it("cleans up expired usage logs, rate counters, and idempotency keys via cron helper", async () => {
    await pool.query(
      `INSERT INTO public_api_rate_counters (bucket_key, window_start, expires_at, count)
       VALUES ('old:bucket', NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 hour', 5)`
    );
    await pool.query(
      `INSERT INTO public_api_idempotency_keys (team_id, user_id, method, endpoint, idempotency_key, request_hash, expires_at)
       VALUES ($1, $2, 'POST', '/v1/x', 'expired-k', 'hash', NOW() - INTERVAL '1 hour')`,
      [teamAId, ownerId]
    );
    await pool.query(
      `INSERT INTO public_api_usage_logs (organization_id, team_id, user_id, method, endpoint, status_code, created_at)
       VALUES ($1, $2, $3, 'GET', '/v1/me', 200, NOW() - INTERVAL '120 days')`,
      [orgId, teamAId, ownerId]
    );

    const cleaned = await runPublicApiCleanup();
    expect(cleaned).not.toBeNull();
    expect(cleaned!.rateCountersDeleted).toBeGreaterThanOrEqual(1);
    expect(cleaned!.idempotencyKeysDeleted).toBeGreaterThanOrEqual(1);
    expect(cleaned!.usageLogsDeleted).toBeGreaterThanOrEqual(1);
  });

  const sendJson = (
    method: "POST" | "PATCH",
    path: string,
    key: string,
    body: unknown,
    extraHeaders: Record<string, string> = {}
  ) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });

  it("refuses every write with an ID from the owner's OTHER team and changes nothing", async () => {
    const countsBefore = async () => ({
      projects: Number((await pool.query(`SELECT COUNT(*) AS c FROM projects`)).rows[0].c),
      tasks: Number((await pool.query(`SELECT COUNT(*) AS c FROM tasks`)).rows[0].c),
      comments: Number((await pool.query(`SELECT COUNT(*) AS c FROM task_comments`)).rows[0].c),
      logs: Number((await pool.query(`SELECT COUNT(*) AS c FROM task_work_log`)).rows[0].c),
    });
    const before = await countsBefore();

    // Cross-team client_id and template_id on POST /v1/projects
    expect((await sendJson("POST", "/v1/projects", ownerWriteKeyA, { name: "Cross Client", client_id: clientBId })).status).toBe(404);
    expect((await sendJson("POST", "/v1/projects", ownerWriteKeyA, { name: "Cross Template", template_id: templateBId })).status).toBe(404);

    // Cross-team project_id / status_id / assignee_ids / parent_task_id on POST /v1/tasks
    expect((await sendJson("POST", "/v1/tasks", ownerWriteKeyA, { project_id: projectB1Id, name: "Cross Proj Task" })).status).toBe(404);
    expect((await sendJson("POST", "/v1/tasks", ownerWriteKeyA, { project_id: projectA1Id, name: "Cross Status Task", status_id: statusB1Id })).status).toBe(400);
    expect((await sendJson("POST", "/v1/tasks", ownerWriteKeyA, { project_id: projectA1Id, name: "Other Proj Status", status_id: statusA2Id })).status).toBe(400);
    expect((await sendJson("POST", "/v1/tasks", ownerWriteKeyA, { project_id: projectA1Id, name: "Cross Assignee", assignee_ids: [ownerTmBId] })).status).toBe(400);
    expect((await sendJson("POST", "/v1/tasks", ownerWriteKeyA, { project_id: projectA1Id, name: "Cross Parent", parent_task_id: taskB1Id })).status).toBe(400);

    // Cross-team PATCH /v1/tasks/:id and cross-team body IDs
    expect((await sendJson("PATCH", `/v1/tasks/${taskB1Id}`, ownerWriteKeyA, { name: "Hacked" })).status).toBe(404);
    expect((await sendJson("PATCH", `/v1/tasks/${taskA1Id}`, ownerWriteKeyA, { name: "Atomic Fail", status_id: statusB1Id })).status).toBe(400);
    expect((await sendJson("PATCH", `/v1/tasks/${taskA1Id}`, ownerWriteKeyA, { assignee_ids: [ownerTmBId] })).status).toBe(400);

    // Cross-team comments & time logs
    expect((await sendJson("POST", `/v1/tasks/${taskB1Id}/comments`, ownerWriteKeyA, { content: "Sneaky" })).status).toBe(404);
    expect((await sendJson("POST", `/v1/tasks/${taskB1Id}/time-logs`, ownerWriteKeyA, { seconds: 60 })).status).toBe(404);

    // Verify NOTHING changed in DB
    const after = await countsBefore();
    expect(after).toEqual(before);
    const taskA1Row = (await pool.query(`SELECT name FROM tasks WHERE id = $1`, [taskA1Id])).rows[0];
    expect(taskA1Row.name).toBe("Task Alpha 1");
    const taskB1Row = (await pool.query(`SELECT name FROM tasks WHERE id = $1`, [taskB1Id])).rows[0];
    expect(taskB1Row.name).toBe("Task Beta Secret");
  });

  it("enforces role permissions for limited member, read-only member, Team Lead (admin_role=TRUE), and restricted project", async () => {
    // Team Lead has admin_role = TRUE in roles, but MUST NOT be treated as admin!
    expect((await sendJson("POST", "/v1/projects", teamLeadWriteKeyA, { name: "Lead Project" })).status).toBe(403);
    expect((await sendJson("POST", "/v1/projects", teamLeadWriteKeyA, { name: "Lead Template", template_id: templateAId })).status).toBe(403);
    expect((await get(`/v1/projects/${projectA2Id}/statuses`, teamLeadWriteKeyA)).status).toBe(404);
    expect((await sendJson("POST", "/v1/tasks", teamLeadWriteKeyA, { project_id: projectA2Id, name: "Hidden" })).status).toBe(404);

    // Read-only member is refused on ALL writes
    expect((await sendJson("POST", "/v1/projects", readOnlyWriteKeyA, { name: "RO Proj" })).status).toBe(403);
    expect((await sendJson("POST", "/v1/tasks", readOnlyWriteKeyA, { project_id: projectA1Id, name: "RO Task" })).status).toBe(403);
    expect((await sendJson("PATCH", `/v1/tasks/${taskA1Id}`, readOnlyWriteKeyA, { name: "RO Edit" })).status).toBe(403);
    expect((await sendJson("POST", `/v1/tasks/${taskA1Id}/comments`, readOnlyWriteKeyA, { content: "RO Comment" })).status).toBe(403);
    expect((await sendJson("POST", `/v1/tasks/${taskA1Id}/time-logs`, readOnlyWriteKeyA, { seconds: 60 })).status).toBe(403);

    // Limited member cannot create projects or touch hidden project A2
    expect((await sendJson("POST", "/v1/projects", memberWriteKeyA, { name: "Member Proj" })).status).toBe(403);
    expect((await sendJson("POST", "/v1/tasks", memberWriteKeyA, { project_id: projectA2Id, name: "Hidden" })).status).toBe(404);
    expect((await sendJson("PATCH", `/v1/tasks/${taskA2Id}`, memberWriteKeyA, { name: "Hidden Edit" })).status).toBe(404);

    // Limited member on restricted project (restrict_task_creation = TRUE)
    const restrictFn = await pool.query(
      `SELECT is_task_creation_restricted($1, $2) AS restricted`,
      [memberId, restrictedProjectAId]
    );
    expect(restrictFn.rows[0]?.restricted).toBe(true);
    expect((await sendJson("POST", "/v1/tasks", memberWriteKeyA, { project_id: restrictedProjectAId, name: "Blocked" })).status).toBe(403);
    expect((await sendJson("PATCH", `/v1/tasks/${restrictedTaskAId}`, memberWriteKeyA, { name: "Blocked" })).status).toBe(403);
  });

  it("refuses comments, time logs and edits on a parent task the member only sees for context", async () => {
    const projectId = (await pool.query(
      `INSERT INTO projects (name, key, team_id, owner_id, status_id, restrict_tasks_to_assignee)
       SELECT 'Alpha Assignee Only', 'AAO', team_id, owner_id, status_id, TRUE FROM projects WHERE id = $1
       RETURNING id`,
      [projectA1Id]
    )).rows[0].id;
    await pool.query(
      `INSERT INTO project_members (project_id, team_member_id, role_id, project_access_level_id)
       SELECT $1, pm.team_member_id, pm.role_id, pm.project_access_level_id
         FROM project_members pm
         JOIN team_members tm ON tm.id = pm.team_member_id
        WHERE pm.project_id = $2 AND tm.user_id = $3`,
      [projectId, projectA1Id, memberId]
    );
    const statusId = (await pool.query(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id, sort_order)
       SELECT name, $1, team_id, category_id, 0 FROM task_statuses WHERE id = $2 RETURNING id`,
      [projectId, statusA1Id]
    )).rows[0].id;
    const addTask = async (name: string, taskNo: number, parentId: string | null): Promise<string> =>
      (await pool.query(
        `INSERT INTO tasks (name, task_no, project_id, status_id, priority_id, reporter_id, parent_task_id, sort_order)
         SELECT $1, $2::INT, $3, $4, priority_id, reporter_id, $5, $2::INT FROM tasks WHERE id = $6 RETURNING id`,
        [name, taskNo, projectId, statusId, parentId, taskA1Id]
      )).rows[0].id;
    const parentId = await addTask("Parent", 1, null);
    const subtaskId = await addTask("Subtask", 2, parentId);
    await pool.query(
      `INSERT INTO tasks_assignees (task_id, project_member_id, team_member_id, assigned_by)
       SELECT $1, pm.id, pm.team_member_id, $3 FROM project_members pm WHERE pm.project_id = $2`,
      [subtaskId, projectId, ownerId]
    );
    const writesOn = async (taskId: string) => (await pool.query(
      `SELECT (SELECT COUNT(*)::INT FROM task_comments WHERE task_id = $1) AS comments,
              (SELECT COUNT(*)::INT FROM task_work_log WHERE task_id = $1) AS logs`,
      [taskId]
    )).rows[0];

    // 403, not 404: the member does see the parent.
    expect((await sendJson("POST", `/v1/tasks/${parentId}/comments`, memberWriteKeyA, { content: "No" })).status).toBe(403);
    expect((await sendJson("POST", `/v1/tasks/${parentId}/time-logs`, memberWriteKeyA, { seconds: 60 })).status).toBe(403);
    expect((await sendJson("PATCH", `/v1/tasks/${parentId}`, memberWriteKeyA, { name: "No" })).status).toBe(403);
    expect(await writesOn(parentId)).toEqual({ comments: 0, logs: 0 });

    expect((await sendJson("POST", `/v1/tasks/${subtaskId}/comments`, memberWriteKeyA, { content: "Yes" })).status).toBe(201);
    expect((await sendJson("POST", `/v1/tasks/${subtaskId}/time-logs`, memberWriteKeyA, { seconds: 60 })).status).toBe(201);
    expect(await writesOn(subtaskId)).toEqual({ comments: 1, logs: 1 });
    expect((await sendJson("POST", `/v1/tasks/${parentId}/comments`, ownerWriteKeyA, { content: "Owner" })).status).toBe(201);

    // A subtask would reveal its parent, so a hidden parent is refused like a missing one.
    const hiddenId = await addTask("Hidden", 3, null);
    const hidden = await sendJson("POST", "/v1/tasks", memberWriteKeyA, { project_id: projectId, name: "Peek", parent_task_id: hiddenId });
    const missing = await sendJson("POST", "/v1/tasks", memberWriteKeyA, { project_id: projectId, name: "Peek", parent_task_id: taskB1Id });
    expect([hidden.status, missing.status]).toEqual([400, 400]);
    expect((await hidden.json()).error.message).toBe((await missing.json()).error.message);
    expect((await sendJson("POST", "/v1/tasks", memberWriteKeyA, { project_id: projectId, name: "Fine", parent_task_id: parentId })).status).toBe(201);
  });

  it("uses an Idempotency-Key per task and refuses bodies nested too deeply", async () => {
    const key = { "Idempotency-Key": "same-key-two-tasks" };
    const other = await (await sendJson("POST", "/v1/tasks", ownerWriteKeyA, { project_id: projectA1Id, name: "Other target" })).json();
    for (const id of [taskA1Id, other.id]) {
      const res = await sendJson("POST", `/v1/tasks/${id}/time-logs`, ownerWriteKeyA, { seconds: 61 }, key);
      expect(res.status).toBe(201);
      expect((await res.json()).task.id).toBe(id);
    }
    const replay = await sendJson("POST", `/v1/tasks/${other.id}/time-logs`, ownerWriteKeyA, { seconds: 61 }, key);
    expect(replay.headers.get("x-idempotency-replayed")).toBe("true");

    const deep = await fetch(`${baseUrl}/v1/tasks`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerWriteKeyA}`, "content-type": "application/json", "Idempotency-Key": "deep" },
      body: `${"[".repeat(5000)}${"]".repeat(5000)}`,
    });
    expect(deep.status).toBe(400);
    expect((await deep.json()).error.code).toBe("invalid_request");
  });

  it("sets completion on tasks created as done and on moves between statuses with the same name", async () => {
    const done = await (await sendJson("POST", "/v1/tasks", ownerWriteKeyA, {
      project_id: projectA1Id, name: "Born done", status_id: statusA1DoneId,
    })).json();
    expect(done.completed).toBe(true);
    expect(done.completed_at).not.toBeNull();
    expect(done.updated_at).toBe(done.created_at);

    const twin = (await pool.query(
      `INSERT INTO task_statuses (name, project_id, team_id, category_id, sort_order)
       SELECT 'Done A1', project_id, team_id, category_id, 9 FROM task_statuses WHERE id = $1 RETURNING id`,
      [statusA1Id]
    )).rows[0].id;
    const open = await (await sendJson("PATCH", `/v1/tasks/${done.id}`, ownerWriteKeyA, { status_id: twin })).json();
    expect(open).toMatchObject({ completed: false, completed_at: null, status: { id: twin } });
    const again = await (await sendJson("PATCH", `/v1/tasks/${done.id}`, ownerWriteKeyA, { status_id: statusA1DoneId })).json();
    expect(again).toMatchObject({ completed: true, status: { id: statusA1DoneId } });
    expect(again.completed_at).not.toBeNull();
  });

  it("lists a backdated time log first when asked what was added", async () => {
    const start = new Date(Date.now() - 1000).toISOString();
    const description = "Use &lt;Button&gt; & <b>";
    const created = await (await sendJson("POST", `/v1/tasks/${taskA1Id}/time-logs`, ownerWriteKeyA, {
      seconds: 62, logged_at: "2026-01-05", description,
    })).json();
    expect(created.description).toBe(description);
    expect(created.logged_at).toBe("2026-01-05T00:00:00.000Z");
    expect(created.created_at >= start).toBe(true);

    const added = await (await get(`/v1/time-logs?created_since=${start}`, ownerKeyA)).json();
    expect(added.data[0].id).toBe(created.id);
    const byWorkDate = await (await get(`/v1/time-logs?limit=1`, ownerKeyA)).json();
    expect(byWorkDate.data[0].id).not.toBe(created.id);
    // Logs from before recorded_at existed fall back to their work date.
    await pool.query(`UPDATE task_work_log SET recorded_at = NULL WHERE id = $1`, [created.id]);
    expect((await (await get(`/v1/time-logs?created_since=${start}`, ownerKeyA)).json()).data.map((l: any) => l.id))
      .not.toContain(created.id);

    // An old log for a future day must not stay above logs added after it.
    const old = (await pool.query(
      `INSERT INTO task_work_log (task_id, user_id, time_spent, created_at, updated_at, recorded_at)
       VALUES ($1, $2, 60, NOW() + INTERVAL '1 year', NOW() - INTERVAL '1 day', NULL) RETURNING id`,
      [taskA1Id, ownerId]
    )).rows[0].id;
    const newest = await (await sendJson("POST", `/v1/tasks/${taskA1Id}/time-logs`, ownerWriteKeyA, { seconds: 63 })).json();
    const recent = (await (await get(`/v1/time-logs?limit=100&created_since=2020-01-01T00:00:00Z`, ownerKeyA)).json()).data;
    expect(recent[0].id).toBe(newest.id);
    expect(recent.map((l: any) => l.id)).toContain(old);
  });

  it("refuses year zero, which PostgreSQL does not have", async () => {
    expect((await sendJson("POST", "/v1/tasks", ownerWriteKeyA, { project_id: projectA1Id, name: "Zero", start_date: "0000-01-01" })).status).toBe(400);
    expect((await get("/v1/tasks?created_since=0000-01-01T00:00:00Z", ownerKeyA)).status).toBe(400);
  });

  it("applies a cleared end date to a template project, and leaves no project when its key is lost to a race", async () => {
    await pool.query(`UPDATE custom_project_templates SET settings = '{"project_duration_days": 10}' WHERE id = $1`, [templateAId]);
    const body = { template_id: templateAId, start_date: "2027-01-04" };
    const withEnd = await (await sendJson("POST", "/v1/projects", ownerWriteKeyA, { ...body, name: "Tpl With End" })).json();
    expect(withEnd.end_date).not.toBeNull();
    const cleared = await (await sendJson("POST", "/v1/projects", ownerWriteKeyA, { ...body, name: "Tpl No End", end_date: null })).json();
    expect(cleared.end_date).toBeNull();

    // Stands in for another request that takes the key between the check and the update.
    await pool.query(`
      CREATE FUNCTION test_take_key() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN RAISE unique_violation; END $$;
      CREATE TRIGGER test_take_key BEFORE UPDATE ON projects FOR EACH ROW
        WHEN (NEW.key = 'RACE1') EXECUTE FUNCTION test_take_key();`);
    try {
      const lost = await sendJson("POST", "/v1/projects", ownerWriteKeyA, { ...body, name: "Tpl Race", key: "RACE1" });
      expect(lost.status).toBe(409);
      expect((await pool.query(`SELECT 1 FROM projects WHERE name = 'Tpl Race'`)).rows).toHaveLength(0);
    } finally {
      await pool.query(`DROP TRIGGER test_take_key ON projects; DROP FUNCTION test_take_key();`);
    }
  });

  it("creates tasks idempotently, updates atomically, sets completion on done, writes activity logs, escapes comments, creates template projects, and logs time", async () => {
    // 1. Create task from limited member key with Idempotency-Key (duplicate creates exactly one!)
    const idemHeaders = { "idempotency-key": "create-task-iso-1" };
    const createRes1 = await sendJson(
      "POST",
      "/v1/tasks",
      memberWriteKeyA,
      {
        project_id: projectA1Id,
        name: "Idem Task",
        description: "<p>Initial</p>",
        priority_id: priorityId,
        assignee_ids: [memberTmAId],
        start_date: "2026-01-05",
        end_date: "2026-01-10",
      },
      idemHeaders
    );
    expect(createRes1.status).toBe(201);
    const createdTask = await createRes1.json();
    expect(createdTask.project.id).toBe(projectA1Id);
    expect(createdTask.status.id).toBe(statusA1Id);
    expect(createdTask.start_date).toBe("2026-01-05");
    expect(createdTask.end_date).toBe("2026-01-10");
    expect(createdTask.assignees.map((a: any) => a.id)).toEqual([memberTmAId]);

    const createRes2 = await sendJson(
      "POST",
      "/v1/tasks",
      memberWriteKeyA,
      {
        project_id: projectA1Id,
        name: "Idem Task",
        description: "<p>Initial</p>",
        priority_id: priorityId,
        assignee_ids: [memberTmAId],
        start_date: "2026-01-05",
        end_date: "2026-01-10",
      },
      idemHeaders
    );
    expect(createRes2.status).toBe(201);
    expect(createRes2.headers.get("x-idempotency-replayed")).toBe("true");
    expect((await createRes2.json()).id).toBe(createdTask.id);

    const idemConflict = await sendJson(
      "POST",
      "/v1/tasks",
      memberWriteKeyA,
      { project_id: projectA1Id, name: "Different Body" },
      idemHeaders
    );
    expect(idemConflict.status).toBe(409);

    const idemCount = await pool.query(
      `SELECT COUNT(*)::int AS c FROM tasks WHERE project_id = $1 AND name = 'Idem Task'`,
      [projectA1Id]
    );
    expect(idemCount.rows[0].c).toBe(1);

    // 2. PATCH with one valid field and one invalid field changes NOTHING (all-or-nothing)
    const badPatch = await sendJson("PATCH", `/v1/tasks/${createdTask.id}`, ownerWriteKeyA, {
      name: "Should Not Persist",
      status_id: statusA2Id,
    });
    expect(badPatch.status).toBe(400);
    const afterBadPatch = (await pool.query(`SELECT name, status_id FROM tasks WHERE id = $1`, [createdTask.id])).rows[0];
    expect(afterBadPatch.name).toBe("Idem Task");
    expect(afterBadPatch.status_id).toBe(statusA1Id);

    // 3. PATCH status to done sets completed_at, completed=true, clears nullable fields, replaces assignees, writes activity logs
    const donePatch = await sendJson("PATCH", `/v1/tasks/${createdTask.id}`, ownerWriteKeyA, {
      name: "Completed Task",
      status_id: statusA1DoneId,
      description: null,
      start_date: null,
      end_date: null,
      assignee_ids: [ownerTmAId],
    });
    expect(donePatch.status).toBe(200);
    const updatedTask = await donePatch.json();
    expect(updatedTask.name).toBe("Completed Task");
    expect(updatedTask.status.id).toBe(statusA1DoneId);
    expect(updatedTask.status.is_done).toBe(true);
    expect(updatedTask.completed).toBe(true);
    expect(updatedTask.completed_at).not.toBeNull();
    expect(updatedTask.description).toBeNull();
    expect(updatedTask.start_date).toBeNull();
    expect(updatedTask.end_date).toBeNull();
    expect(updatedTask.assignees.map((a: any) => a.id)).toEqual([ownerTmAId]);

    const taskLogs = await pool.query(
      `SELECT attribute_type, log_type FROM task_activity_logs WHERE task_id = $1`,
      [createdTask.id]
    );
    const logTypes = taskLogs.rows.map((r: any) => `${r.attribute_type}:${r.log_type}`);
    expect(logTypes).toContain("name:update");
    expect(logTypes).toContain("status:update");
    expect(logTypes).toContain("assignee:assign");
    expect(logTypes).toContain("assignee:unassign");

    // 4. Plain-text comment escapes/strips HTML and writes activity log
    const commentRes = await sendJson(
      "POST",
      `/v1/tasks/${createdTask.id}/comments`,
      memberWriteKeyA,
      { content: "Hello <script>alert(1)</script> & friends" }
    );
    expect(commentRes.status).toBe(201);
    const createdComment = await commentRes.json();
    expect(createdComment.task_id).toBe(createdTask.id);
    expect(createdComment.content).toBe("Hello <script>alert(1)</script> & friends");
    const storedComment = await pool.query(`SELECT text_content FROM task_comment_contents WHERE comment_id = $1`, [createdComment.id]);
    expect(storedComment.rows[0].text_content).toBe("Hello &lt;script&gt;alert(1)&lt;/script&gt; &amp; friends");
    expect(createdComment.author.id).toBe(memberId);

    const commentLog = await pool.query(
      `SELECT COUNT(*)::int AS c FROM task_activity_logs WHERE task_id = $1 AND attribute_type = 'comment' AND log_type = 'create'`,
      [createdTask.id]
    );
    expect(commentLog.rows[0].c).toBe(1);

    // 5. Time log for key owner only, matches GET shape, writes activity log
    const timeLogRes = await sendJson(
      "POST",
      `/v1/tasks/${createdTask.id}/time-logs`,
      memberWriteKeyA,
      { seconds: 1200, description: "API work", logged_at: "2026-01-06" }
    );
    expect(timeLogRes.status).toBe(201);
    const createdTimeLog = await timeLogRes.json();
    expect(createdTimeLog.task.id).toBe(createdTask.id);
    expect(createdTimeLog.user.id).toBe(memberId);
    expect(createdTimeLog.seconds).toBe(1200);
    expect(createdTimeLog.description).toBe("API work");

    const timeActivity = await pool.query(
      `SELECT COUNT(*)::int AS c FROM task_activity_logs WHERE task_id = $1 AND attribute_type = 'time_log' AND log_type = 'create'`,
      [createdTask.id]
    );
    expect(timeActivity.rows[0].c).toBe(1);

    // The workspace audit log is written after the commit, so wait for it.
    const expectedAudit = ["task_created", "task_updated", "time_log_added"];
    let auditTypes: string[] = [];
    for (let attempt = 0; attempt < 50; attempt++) {
      auditTypes = (
        await pool.query(
          `SELECT DISTINCT event_type FROM audit_events WHERE team_id = $1 AND event_type = ANY($2) ORDER BY event_type`,
          [teamAId, expectedAudit]
        )
      ).rows.map((r: any) => r.event_type);
      if (auditTypes.length === expectedAudit.length) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(auditTypes).toEqual(expectedAudit);

    // 6. Regular project + Custom template project creation
    // Reset ownerWriteKeyA rate counter slot only if needed; we are well under 20 writes.
    const tplProjRes = await sendJson("POST", "/v1/projects", ownerWriteKeyA, {
      name: "From Alpha Template",
      template_id: templateAId,
      client_id: clientAId,
      start_date: "2026-02-01",
    });
    expect(tplProjRes.status).toBe(201);
    const tplProj = await tplProjRes.json();
    expect(tplProj.name).toBe("From Alpha Template");
    expect(tplProj.client.id).toBe(clientAId);
    expect(tplProj.start_date).toBe("2026-02-01");

    // Duplicate project name returns 409
    const dupProjRes = await sendJson("POST", "/v1/projects", ownerWriteKeyA, {
      name: "From Alpha Template",
    });
    expect(dupProjRes.status).toBe(409);

    // Regular project creation returns 201 with matching GET shape
    const regProjRes = await sendJson("POST", "/v1/projects", ownerWriteKeyA, {
      name: "Regular API Project",
      key: "reg",
      color: "#52c41a",
      client_id: clientAId,
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      notes: "Created via public API",
    });
    expect(regProjRes.status).toBe(201);
    const regProj = await regProjRes.json();
    expect(regProj.name).toBe("Regular API Project");
    expect(regProj.key).toBe("REG");
    expect(regProj.color).toBe("#52c41a");
    expect(regProj.client.id).toBe(clientAId);
    expect(regProj.start_date).toBe("2026-03-01");
    expect(regProj.end_date).toBe("2026-03-31");
  });
});
