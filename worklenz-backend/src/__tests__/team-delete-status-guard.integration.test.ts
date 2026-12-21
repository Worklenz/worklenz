import { randomUUID } from "crypto";
import { Pool } from "pg";

interface Migration {
  up(pgm: { sql(statement: string): void }): void;
  down(pgm: { sql(statement: string): void }): void;
}

const migration: Migration = require("../../database/pg-migrations/1794259200000_guard_team_deletion_external_project_statuses");
const integration = process.env.TEST_TEAM_GUARD_DATABASE_URL ? describe : describe.skip;

integration("team deletion status guard", () => {
  const schema = `team_guard_${randomUUID().replace(/-/g, "")}`;
  const oldTeam = randomUUID();
  const projectTeam = randomUUID();
  const project = randomUUID();
  const status = randomUUID();
  const task = randomUUID();
  let admin: Pool;
  let pool: Pool;

  const apply = async (direction: "up" | "down") => {
    const statements: string[] = [];
    migration[direction]({ sql: statement => statements.push(statement) });
    for (const statement of statements) await pool.query(statement);
  };

  beforeAll(async () => {
    const connectionString = process.env.TEST_TEAM_GUARD_DATABASE_URL;
    admin = new Pool({ connectionString });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString, options: `-c search_path=${schema},public` });
    await pool.query(`
      CREATE TABLE teams (id UUID PRIMARY KEY);
      CREATE TABLE projects (id UUID PRIMARY KEY, team_id UUID REFERENCES teams(id) ON DELETE CASCADE);
      CREATE TABLE task_statuses (id UUID PRIMARY KEY, project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
        team_id UUID REFERENCES teams(id) ON DELETE CASCADE);
      CREATE TABLE tasks (id UUID PRIMARY KEY, status_id UUID REFERENCES task_statuses(id) ON DELETE CASCADE);
    `);
    await apply("up");
  });

  afterAll(async () => {
    if (pool) await pool.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  });

  it("prevents a team deletion from cascading into another team's project", async () => {
    await pool.query("INSERT INTO teams VALUES ($1), ($2)", [oldTeam, projectTeam]);
    await pool.query("INSERT INTO projects VALUES ($1, $2)", [project, projectTeam]);
    await pool.query("INSERT INTO task_statuses VALUES ($1, $2, $3)", [status, project, oldTeam]);
    await pool.query("INSERT INTO tasks VALUES ($1, $2)", [task, status]);

    await expect(pool.query("DELETE FROM teams WHERE id = $1", [oldTeam])).rejects.toMatchObject({
      code: "23503", constraint: "team_external_project_statuses_guard",
    });
    expect((await pool.query("SELECT id FROM tasks WHERE id = $1", [task])).rowCount).toBe(1);

    await pool.query("UPDATE task_statuses SET team_id = $1 WHERE id = $2", [projectTeam, status]);
    expect((await pool.query("DELETE FROM teams WHERE id = $1", [oldTeam])).rowCount).toBe(1);
    expect((await pool.query("SELECT id FROM tasks WHERE id = $1", [task])).rowCount).toBe(1);
  });

  it("allows deletion of a team with its own project and statuses", async () => {
    expect((await pool.query("DELETE FROM teams WHERE id = $1", [projectTeam])).rowCount).toBe(1);
    expect((await pool.query("SELECT id FROM tasks WHERE id = $1", [task])).rowCount).toBe(0);
  });
});
