import { randomUUID } from "crypto";
import { Client } from "pg";

// Needs a disposable database with the base schema and every migration applied (e.g. fix_access).
// Each test runs inside a transaction that is rolled back so the database stays clean.
const url = process.env.PROJECT_SAVE_ACCESS_TEST_DATABASE_URL;
const describeDatabase = url ? describe : describe.skip;

describeDatabase("update_project preserves member access levels (PostgreSQL)", () => {
  const db = new Client({ connectionString: url });
  const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0];
  const id = async (sql: string, params: unknown[] = []): Promise<string> => (await one(`${sql} RETURNING id`, params)).id;

  let ownerUserId: string;
  let teamId: string;
  let defaultRoleId: string;
  let projectId: string;
  let otherProjectId: string;

  let adminTmId: string;
  let secondAdminTmId: string;
  let pmTmId: string;
  let memberTmId: string;
  let outsideMemberTmId: string;
  let projectGuestTmId: string;
  let outsideGuestTmId: string;

  const createTeamMember = async (name: string): Promise<string> => {
    const userId = await id(
      "INSERT INTO users (name, email, timezone_id) SELECT $1, $2, id FROM timezones LIMIT 1",
      [name, `${randomUUID()}@example.com`]
    );
    return id(
      "INSERT INTO team_members (team_id, user_id, role_id, active) VALUES ($1, $2, $3, TRUE)",
      [teamId, userId, defaultRoleId]
    );
  };

  const addProjectMember = async (
    targetProjectId: string,
    teamMemberId: string,
    accessKey: "ADMIN" | "PROJECT_MANAGER" | "MEMBER" | "GUEST",
    financeAccess = false
  ) => {
    await db.query(
      `INSERT INTO project_members (team_member_id, project_id, project_access_level_id, role_id, finance_access)
       VALUES ($1, $2, (SELECT id FROM project_access_levels WHERE key = $3), $4, $5)`,
      [teamMemberId, targetProjectId, accessKey, defaultRoleId, financeAccess]
    );
  };

  const memberState = async (teamMemberId: string, targetProjectId = projectId) =>
    one(
      `SELECT pal.key AS access_level, pm.finance_access, tm.is_guest
       FROM team_members tm
       LEFT JOIN project_members pm ON pm.team_member_id = tm.id AND pm.project_id = $2
       LEFT JOIN project_access_levels pal ON pal.id = pm.project_access_level_id
       WHERE tm.id = $1`,
      [teamMemberId, targetProjectId]
    );

  const saveProject = async (teamMemberId: string | null, overrides: Record<string, unknown> = {}) => {
    const current = await one(
      "SELECT name, key, color_code, status_id, health_id, priority_id FROM projects WHERE id = $1",
      [projectId]
    );
    return db.query("SELECT update_project($1::json) AS project", [
      JSON.stringify({
        ...current,
        id: projectId,
        team_id: teamId,
        user_id: ownerUserId,
        team_member_id: teamMemberId,
        ...overrides,
      }),
    ]);
  };

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  beforeEach(async () => {
    await db.query("BEGIN");

    ownerUserId = await id(
      "INSERT INTO users (name, email, timezone_id) SELECT 'Owner', $1, id FROM timezones LIMIT 1",
      [`${randomUUID()}@example.com`]
    );
    const orgId = await id("INSERT INTO organizations (organization_name, user_id) VALUES ('Org', $1)", [ownerUserId]);
    teamId = await id(
      "INSERT INTO teams (name, user_id, organization_id) VALUES ('Team', $1, $2)",
      [ownerUserId, orgId]
    );
    defaultRoleId = await id(
      "INSERT INTO roles (name, team_id, default_role) VALUES ('Member', $1, TRUE)",
      [teamId]
    );

    projectId = await id(
      `INSERT INTO projects (name, key, color_code, team_id, owner_id, status_id, health_id, priority_id)
       SELECT 'Alpha', 'ALP', '#70a6f3', $1, $2,
              (SELECT id FROM sys_project_statuses LIMIT 1),
              (SELECT id FROM sys_project_healths LIMIT 1),
              (SELECT id FROM sys_project_priorities LIMIT 1)`,
      [teamId, ownerUserId]
    );
    otherProjectId = await id(
      `INSERT INTO projects (name, key, color_code, team_id, owner_id, status_id, health_id, priority_id)
       SELECT 'Beta', 'BET', '#70a6f3', $1, $2,
              (SELECT id FROM sys_project_statuses LIMIT 1),
              (SELECT id FROM sys_project_healths LIMIT 1),
              (SELECT id FROM sys_project_priorities LIMIT 1)`,
      [teamId, ownerUserId]
    );

    adminTmId = await createTeamMember("Admin One");
    secondAdminTmId = await createTeamMember("Admin Two");
    pmTmId = await createTeamMember("Current PM");
    memberTmId = await createTeamMember("Regular Member");
    outsideMemberTmId = await createTeamMember("Outside Member");
    projectGuestTmId = await createTeamMember("Project Guest");
    outsideGuestTmId = await createTeamMember("Outside Guest");

    await addProjectMember(projectId, adminTmId, "ADMIN");
    await addProjectMember(projectId, secondAdminTmId, "ADMIN");
    await addProjectMember(projectId, pmTmId, "PROJECT_MANAGER", false);
    await addProjectMember(projectId, memberTmId, "MEMBER");
    await addProjectMember(projectId, projectGuestTmId, "GUEST");
    await addProjectMember(otherProjectId, outsideGuestTmId, "GUEST");
  });

  afterEach(() => db.query("ROLLBACK"));

  it("keeps ADMIN, GUEST (and is_guest), MEMBER, and existing PM finance_access when saving with the same manager", async () => {
    await saveProject(pmTmId, { name: "Alpha Renamed" });

    expect(await memberState(pmTmId)).toEqual({ access_level: "PROJECT_MANAGER", finance_access: false, is_guest: false });
    expect(await memberState(adminTmId)).toEqual({ access_level: "ADMIN", finance_access: false, is_guest: false });
    expect(await memberState(secondAdminTmId)).toEqual({ access_level: "ADMIN", finance_access: false, is_guest: false });
    expect(await memberState(memberTmId)).toEqual({ access_level: "MEMBER", finance_access: false, is_guest: false });
    expect(await memberState(projectGuestTmId)).toEqual({ access_level: "GUEST", finance_access: false, is_guest: true });
  });

  it("demotes only the previous PROJECT_MANAGER when switching to another existing member", async () => {
    await saveProject(memberTmId);

    expect(await memberState(pmTmId)).toEqual({ access_level: "MEMBER", finance_access: false, is_guest: false });
    expect(await memberState(memberTmId)).toEqual({ access_level: "PROJECT_MANAGER", finance_access: true, is_guest: false });
    expect(await memberState(adminTmId)).toEqual({ access_level: "ADMIN", finance_access: false, is_guest: false });
    expect(await memberState(projectGuestTmId)).toEqual({ access_level: "GUEST", finance_access: false, is_guest: true });
  });

  it("promotes an ADMIN selected as new manager while leaving other ADMINs and GUESTs untouched", async () => {
    await saveProject(adminTmId);

    expect(await memberState(pmTmId)).toEqual({ access_level: "MEMBER", finance_access: false, is_guest: false });
    expect(await memberState(adminTmId)).toEqual({ access_level: "PROJECT_MANAGER", finance_access: true, is_guest: false });
    expect(await memberState(secondAdminTmId)).toEqual({ access_level: "ADMIN", finance_access: false, is_guest: false });
    expect(await memberState(projectGuestTmId)).toEqual({ access_level: "GUEST", finance_access: false, is_guest: true });
  });

  it("adds an outside team member as PROJECT_MANAGER while leaving ADMIN and GUEST untouched", async () => {
    await saveProject(outsideMemberTmId);

    expect(await memberState(pmTmId)).toEqual({ access_level: "MEMBER", finance_access: false, is_guest: false });
    expect(await memberState(outsideMemberTmId)).toEqual({ access_level: "PROJECT_MANAGER", finance_access: true, is_guest: false });
    expect(await memberState(adminTmId)).toEqual({ access_level: "ADMIN", finance_access: false, is_guest: false });
    expect(await memberState(projectGuestTmId)).toEqual({ access_level: "GUEST", finance_access: false, is_guest: true });
  });

  it("demotes only the previous PROJECT_MANAGER when clearing the manager", async () => {
    await saveProject(null);

    expect(await memberState(pmTmId)).toEqual({ access_level: "MEMBER", finance_access: false, is_guest: false });
    expect(await memberState(adminTmId)).toEqual({ access_level: "ADMIN", finance_access: false, is_guest: false });
    expect(await memberState(secondAdminTmId)).toEqual({ access_level: "ADMIN", finance_access: false, is_guest: false });
    expect(await memberState(memberTmId)).toEqual({ access_level: "MEMBER", finance_access: false, is_guest: false });
    expect(await memberState(projectGuestTmId)).toEqual({ access_level: "GUEST", finance_access: false, is_guest: true });
  });

  it.each([
    ["guest on the same project", () => projectGuestTmId],
    ["guest on another project in the team", () => outsideGuestTmId],
  ])("refuses to promote a %s to project manager and leaves roles untouched", async (_label, getGuestId) => {
    const guestId = getGuestId();
    await db.query("SAVEPOINT before_guest_pm");
    await expect(saveProject(guestId)).rejects.toThrow("MEMBER_DIFFERENT_ACCESS_LEVEL:GUEST");
    await db.query("ROLLBACK TO SAVEPOINT before_guest_pm");

    expect(await memberState(pmTmId)).toEqual({ access_level: "PROJECT_MANAGER", finance_access: false, is_guest: false });
    expect(await memberState(projectGuestTmId)).toEqual({ access_level: "GUEST", finance_access: false, is_guest: true });
    expect(await memberState(outsideGuestTmId, otherProjectId)).toEqual({ access_level: "GUEST", finance_access: false, is_guest: true });
  });
});
