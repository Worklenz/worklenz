// Run with pg_virtualenv node --test scripts/tests/read-only-assignment.test.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const migration = require("../../database/pg-migrations/1795990001000_guard_read_only_task_assignees");

test("task assignment restrictions preserve existing records and permit unassignment", async () => {
  const db = new Client();
  await db.connect();
  const task = randomUUID(), member = randomUUID(), pm = randomUUID(), secondTask = randomUUID();
  const assign = (id) => db.query("INSERT INTO tasks_assignees VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [id, pm, member]);
  try {
    await db.query("BEGIN");
    await db.query(`CREATE SCHEMA "fixture_${task}"; SET LOCAL search_path TO "fixture_${task}";
      CREATE TABLE team_members (id uuid PRIMARY KEY, is_read_only boolean);
      CREATE TABLE project_members (id uuid PRIMARY KEY, team_member_id uuid);
      CREATE TABLE tasks_assignees (task_id uuid, project_member_id uuid, team_member_id uuid, PRIMARY KEY(task_id, project_member_id));`);
    await migration.up({ sql: q => db.query(q) });
    await db.query("INSERT INTO team_members VALUES ($1,FALSE)", [member]);
    await db.query("INSERT INTO project_members VALUES ($1,$2)", [pm,member]);
    await assign(task);
    await db.query("UPDATE team_members SET is_read_only=TRUE");
    await assign(task);
    await db.query("SAVEPOINT before_new");
    await assert.rejects(assign(secondTask), { code: "WL403" });
    await db.query("ROLLBACK TO SAVEPOINT before_new");
    await assert.rejects(db.query("UPDATE tasks_assignees SET task_id=$1", [secondTask]), { code: "WL403" });
    await db.query("ROLLBACK TO SAVEPOINT before_new");
    assert.equal((await db.query("DELETE FROM tasks_assignees WHERE task_id=$1", [task])).rowCount, 1);
    await db.query("UPDATE team_members SET is_read_only=FALSE");
    await assign(secondTask);
    await migration.down({ sql: q => db.query(q) });
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
