import { randomUUID } from "crypto";
import { Pool } from "pg";

interface Migration { up(pgm: { sql(statement: string): void }): void; }
const initialGuard: Migration = require("../../database/pg-migrations/1794259200000_guard_team_deletion_external_project_statuses");
const extendedGuard: Migration = require("../../database/pg-migrations/1794345600000_guard_team_deletion_cross_project_dependencies");
const integration = process.env.TEST_TEAM_GUARD_DATABASE_URL ? describe : describe.skip;

integration("cross-project team deletion guard", () => {
  const oldTeam = randomUUID();
  const targetTeam = randomUUID();
  const project = randomUUID();
  const task = randomUUID();
  const member = randomUUID();
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.TEST_TEAM_GUARD_DATABASE_URL });
    const database = (await pool.query("SELECT current_database() name")).rows[0].name as string;
    if (!database.startsWith("team_guard_test_")) throw new Error("Tests require a disposable team_guard_test database");
    await pool.query(`
      CREATE TABLE teams (id UUID PRIMARY KEY);
      CREATE TABLE clients (id UUID PRIMARY KEY, team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE project_categories (id UUID PRIMARY KEY, team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE project_folders (id UUID PRIMARY KEY, team_id UUID REFERENCES teams);
      CREATE TABLE projects (id UUID PRIMARY KEY, team_id UUID REFERENCES teams ON DELETE CASCADE,
        client_id UUID REFERENCES clients ON DELETE SET NULL, category_id UUID REFERENCES project_categories ON DELETE CASCADE,
        folder_id UUID REFERENCES project_folders ON DELETE SET NULL);
      CREATE TABLE task_statuses (id UUID PRIMARY KEY, project_id UUID REFERENCES projects ON DELETE CASCADE,
        team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE tasks (id UUID PRIMARY KEY, project_id UUID REFERENCES projects ON DELETE CASCADE,
        status_id UUID REFERENCES task_statuses ON DELETE CASCADE);
      CREATE TABLE team_members (id UUID PRIMARY KEY, team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE project_members (id UUID PRIMARY KEY, project_id UUID REFERENCES projects ON DELETE CASCADE,
        team_member_id UUID REFERENCES team_members ON DELETE CASCADE);
      CREATE TABLE tasks_assignees (task_id UUID REFERENCES tasks ON DELETE CASCADE,
        team_member_id UUID REFERENCES team_members ON DELETE CASCADE);
      CREATE TABLE task_comments (id UUID PRIMARY KEY, task_id UUID REFERENCES tasks ON DELETE CASCADE,
        team_member_id UUID REFERENCES team_members ON DELETE CASCADE);
      CREATE TABLE team_labels (id UUID PRIMARY KEY, team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE task_labels (task_id UUID REFERENCES tasks ON DELETE CASCADE,
        label_id UUID REFERENCES team_labels ON DELETE CASCADE);
      CREATE TABLE custom_project_templates (id UUID PRIMARY KEY, team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE cpt_tasks (id UUID PRIMARY KEY, template_id UUID REFERENCES custom_project_templates ON DELETE CASCADE);
      CREATE TABLE cpt_task_statuses (id UUID PRIMARY KEY, template_id UUID REFERENCES custom_project_templates ON DELETE CASCADE,
        team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE cpt_task_labels (task_id UUID REFERENCES cpt_tasks ON DELETE CASCADE,
        label_id UUID REFERENCES team_labels ON DELETE CASCADE);
      CREATE TABLE project_logs (id UUID PRIMARY KEY, project_id UUID REFERENCES projects ON DELETE CASCADE,
        team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE task_attachments (id UUID PRIMARY KEY, project_id UUID REFERENCES projects ON DELETE CASCADE,
        task_id UUID REFERENCES tasks ON DELETE SET NULL, team_id UUID REFERENCES teams ON DELETE CASCADE);
      CREATE TABLE user_notifications (id UUID PRIMARY KEY, project_id UUID REFERENCES projects ON DELETE CASCADE,
        team_id UUID REFERENCES teams ON DELETE CASCADE);
    `);
    for (const migration of [initialGuard, extendedGuard]) {
      const statements: string[] = [];
      migration.up({ sql: sql => statements.push(sql) });
      for (const sql of statements) await pool.query(sql);
    }
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE teams CASCADE");
    await pool.query("INSERT INTO teams VALUES ($1), ($2)", [oldTeam, targetTeam]);
    await pool.query("INSERT INTO projects(id, team_id) VALUES ($1, $2)", [project, targetTeam]);
    await pool.query("INSERT INTO tasks(id, project_id) VALUES ($1, $2)", [task, project]);
    await pool.query("INSERT INTO team_members VALUES ($1, $2)", [member, oldTeam]);
  });

  afterAll(async () => { if (pool) await pool.end(); });

  it.each([
    ["status", async () => pool.query("INSERT INTO task_statuses VALUES ($1,$2,$3)", [randomUUID(), project, oldTeam])],
    ["project history", async () => pool.query("INSERT INTO project_logs VALUES ($1,$2,$3)", [randomUUID(), project, oldTeam])],
    ["project attachment", async () => pool.query("INSERT INTO task_attachments VALUES ($1,$2,NULL,$3)", [randomUUID(), project, oldTeam])],
    ["project notification", async () => pool.query("INSERT INTO user_notifications VALUES ($1,$2,$3)", [randomUUID(), project, oldTeam])],
    ["project membership", async () => pool.query("INSERT INTO project_members VALUES ($1,$2,$3)", [randomUUID(), project, member])],
    ["task assignment", async () => pool.query("INSERT INTO tasks_assignees VALUES ($1,$2)", [task, member])],
    ["task comment", async () => pool.query("INSERT INTO task_comments VALUES ($1,$2,$3)", [randomUUID(), task, member])],
    ["task label", async () => {
      const label = randomUUID();
      await pool.query("INSERT INTO team_labels VALUES ($1,$2)", [label, oldTeam]);
      await pool.query("INSERT INTO task_labels VALUES ($1,$2)", [task, label]);
    }],
    ["template status", async () => {
      const template = randomUUID();
      await pool.query("INSERT INTO custom_project_templates VALUES ($1,$2)", [template, targetTeam]);
      await pool.query("INSERT INTO cpt_task_statuses VALUES ($1,$2,$3)", [randomUUID(), template, oldTeam]);
    }],
    ["template label", async () => {
      const template = randomUUID(); const templateTask = randomUUID(); const label = randomUUID();
      await pool.query("INSERT INTO custom_project_templates VALUES ($1,$2)", [template, targetTeam]);
      await pool.query("INSERT INTO cpt_tasks VALUES ($1,$2)", [templateTask, template]);
      await pool.query("INSERT INTO team_labels VALUES ($1,$2)", [label, oldTeam]);
      await pool.query("INSERT INTO cpt_task_labels VALUES ($1,$2)", [templateTask, label]);
    }],
    ["client", async () => {
      const client = randomUUID();
      await pool.query("INSERT INTO clients VALUES ($1,$2)", [client, oldTeam]);
      await pool.query("UPDATE projects SET client_id=$1 WHERE id=$2", [client, project]);
    }],
    ["project category", async () => {
      const category = randomUUID();
      await pool.query("INSERT INTO project_categories VALUES ($1,$2)", [category, oldTeam]);
      await pool.query("UPDATE projects SET category_id=$1 WHERE id=$2", [category, project]);
    }],
  ])("blocks deletion when another team's project uses a %s", async (_name, createDependency) => {
    await createDependency();
    await expect(pool.query("DELETE FROM teams WHERE id=$1", [oldTeam])).rejects.toMatchObject({
      code: "23503", constraint: "team_external_project_statuses_guard",
    });
    expect((await pool.query("SELECT id FROM projects WHERE id=$1", [project])).rowCount).toBe(1);
  });

  it("allows deletion when the team's records are not linked to another project", async () => {
    expect((await pool.query("DELETE FROM teams WHERE id=$1", [oldTeam])).rowCount).toBe(1);
  });
});
