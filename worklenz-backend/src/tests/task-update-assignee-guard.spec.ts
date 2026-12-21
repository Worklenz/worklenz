import { Client, Pool, PoolClient } from "pg";
import TasksController from "../controllers/tasks-controller";
import db from "../config/db";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));

const integration = process.env.TEST_TASK_GUARD_DATABASE_URL ? describe : describe.skip;

const taskId = "00000000-0000-0000-0000-000000000001";
const memberId = "00000000-0000-0000-0000-000000000002";
const readAt = "2026-01-01T00:00:00.000Z";

async function guardedUpdate() {
  const res: any = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };
  const req: any = {
    params: { id: taskId },
    user: { id: "user-1", team_id: "team-1" },
    // The caller read the task while nobody was assigned to it.
    body: { name: "Renamed", expected_updated_at: readAt, expected_assignees: [] },
  };
  await TasksController.update(req, res);
  return res.send.mock.calls[0][0];
}

describe("guarded task update and assignees", () => {
  function mockClient(assignees: string[]) {
    const client = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes("FOR UPDATE")) return { rows: [{}] };
        if (sql.includes("FROM tasks_assignees")) return { rows: assignees.map(id => ({ team_member_id: id })) };
        if (sql.includes("update_task")) return { rows: [{ task: null }] };
        return { rows: [{}] };
      }),
      release: jest.fn(),
    };
    (db.pool.connect as jest.Mock).mockResolvedValue(client);
    return client;
  }

  it("refuses the write when an assignment was committed after the task was read", async () => {
    const client = mockClient([memberId]);

    const response = await guardedUpdate();

    expect(response.done).toBe(false);
    const statements = client.query.mock.calls.map(([sql]) => sql);
    expect(statements.some(sql => sql.includes("update_task"))).toBe(false);
    expect(statements[statements.length - 1]).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalled();
  });

  it("reads the assignees only after locking the task row", async () => {
    const client = mockClient([]);

    const response = await guardedUpdate();

    expect(response.done).toBe(true);
    const statements = client.query.mock.calls.map(([sql]) => sql);
    const lock = statements.findIndex(sql => sql.includes("FOR UPDATE"));
    const read = statements.findIndex(sql => sql.includes("FROM tasks_assignees"));
    expect(lock).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(lock);
    expect(statements[statements.length - 1]).toBe("COMMIT");
  });
});

// Run only against a disposable database: the fixture schema has to be committed
// so that two connections can see it. It is dropped afterwards.
integration("guarded task update against concurrent assignments", () => {
  const schema = `task_guard_${process.pid}`;
  let pool: Pool;
  let other: Client;
  let afterLock: (() => Promise<void>) | undefined;

  const assign = () => other.query("INSERT INTO tasks_assignees (task_id, team_member_id) VALUES ($1, $2)", [taskId, memberId]);
  const count = async (table: string) => (await other.query(`SELECT COUNT(*)::INT AS count FROM ${table}`)).rows[0].count;

  beforeAll(async () => {
    const connection = { connectionString: process.env.TEST_TASK_GUARD_DATABASE_URL, options: `-c search_path=${schema}` };
    pool = new Pool(connection);
    other = new Client(connection);
    await other.connect();
    await other.query(`
      CREATE SCHEMA ${schema};
      CREATE TABLE tasks (id UUID PRIMARY KEY, updated_at TIMESTAMPTZ NOT NULL);
      CREATE TABLE tasks_assignees (task_id UUID NOT NULL REFERENCES tasks ON DELETE CASCADE, team_member_id UUID NOT NULL);
      CREATE TABLE writes (body JSON);
      CREATE FUNCTION handle_on_task_status_change(TEXT, TEXT, TEXT) RETURNS JSON LANGUAGE SQL AS 'SELECT NULL::JSON';
      CREATE FUNCTION update_task(_body JSON) RETURNS JSON LANGUAGE SQL AS 'INSERT INTO writes VALUES (_body); SELECT NULL::JSON';
    `);
  });

  beforeEach(async () => {
    afterLock = undefined;
    await other.query("TRUNCATE tasks_assignees, tasks, writes");
    await other.query("INSERT INTO tasks (id, updated_at) VALUES ($1, $2)", [taskId, readAt]);
    (db.pool.connect as jest.Mock).mockImplementation(async () => {
      const client: PoolClient = await pool.connect();
      return {
        query: async (sql: string, values?: unknown[]) => {
          const result = await client.query(sql, values);
          if (sql.includes("FOR UPDATE")) await afterLock?.();
          return result;
        },
        release: () => client.release(),
      };
    });
  });

  afterAll(async () => {
    await other.query(`DROP SCHEMA ${schema} CASCADE`);
    await other.end();
    await pool.end();
  });

  it("refuses the write when the assignment committed before the lock", async () => {
    await assign();

    const response = await guardedUpdate();

    expect(response.done).toBe(false);
    expect(await count("writes")).toBe(0);
    expect(await count("tasks_assignees")).toBe(1);
  });

  it("makes an assignment started under the lock wait until the update commits", async () => {
    const observer = new Client({ connectionString: process.env.TEST_TASK_GUARD_DATABASE_URL });
    await observer.connect();
    const { rows: [{ pid }] } = await other.query("SELECT pg_backend_pid() AS pid");
    let assignment: Promise<unknown> | undefined;
    let writesSeenByAssignment: number | undefined;

    afterLock = async () => {
      assignment = assign().then(async () => { writesSeenByAssignment = await count("writes"); });
      // Continue the update only once PostgreSQL reports the insert as blocked.
      for (let attempt = 0; attempt < 200; attempt++) {
        const { rows } = await observer.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1", [pid]);
        if (rows[0]?.wait_event_type === "Lock") return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error("The assignment did not wait for the task row lock");
    };

    try {
      const response = await guardedUpdate();
      await assignment;

      expect(response.done).toBe(true);
      // The insert finished only after the update's write was committed.
      expect(writesSeenByAssignment).toBe(1);
      expect(await count("tasks_assignees")).toBe(1);
    } finally {
      await observer.end();
    }
  });
});
