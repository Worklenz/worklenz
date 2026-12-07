import path from "path";

interface Migration {
  up: (builder: { sql: (statement: string) => void }) => Promise<void>;
  down: (builder: { sql: (statement: string) => void }) => Promise<void>;
}

describe("1796410000000_recurring_task_property_inheritance migration", () => {
  const migrationPath = path.resolve(
    __dirname,
    "../../database/pg-migrations/1796410000000_recurring_task_property_inheritance.js"
  );
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const migration = require(migrationPath) as Migration;

  it("adds inherited property columns and captures assigned_by in the template function", async () => {
    const statements: string[] = [];
    await migration.up({ sql: statement => statements.push(statement) });
    const sql = statements.join("\n");

    expect(sql).not.toMatch(/^\s*BEGIN;/m);
    expect(sql).not.toMatch(/^\s*COMMIT;/m);
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS phase_id UUID");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS total_minutes NUMERIC");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS billable BOOLEAN");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS due_time TIME");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS issue_type TEXT");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS epic_id UUID");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS story_points DOUBLE PRECISION");
    expect(sql).toContain("'assigned_by', tas.assigned_by");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION create_recurring_task_template");
    expect(sql).toContain("t.total_minutes");
    expect(sql).toContain("t.billable");
    expect(sql).toContain("(SELECT phase_id FROM task_phase WHERE task_id = t.id LIMIT 1)");
    // duration_days must not be mutated in the backfill (not safely reversible)
    expect(sql).not.toMatch(/duration_days\s*=\s*COALESCE\(trt\.duration_days/);
  });

  it("reverses assignees backfill and drops inherited columns on rollback", async () => {
    const statements: string[] = [];
    await migration.down({ sql: statement => statements.push(statement) });
    const sql = statements.join("\n");

    expect(sql).not.toMatch(/^\s*BEGIN;/m);
    expect(sql).not.toMatch(/^\s*COMMIT;/m);
    expect(sql).toContain("'project_member_id', elem->>'project_member_id'");
    expect(sql).toContain("'team_member_id', elem->>'team_member_id'");
    expect(sql).toContain("DROP COLUMN IF EXISTS phase_id");
    expect(sql).toContain("DROP COLUMN IF EXISTS total_minutes");
    expect(sql).toContain("DROP COLUMN IF EXISTS billable");
    expect(sql).toContain("DROP COLUMN IF EXISTS story_points");
  });
});
