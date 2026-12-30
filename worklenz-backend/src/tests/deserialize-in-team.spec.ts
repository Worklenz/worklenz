import { Passport } from "passport";
import { Client, Pool } from "pg";
import db from "../config/db";
import passportConfig from "../passport";
import { deserialize, deserializeInTeam } from "../passport/deserialize";
import { reevaluateDowngradeAfterInvitationAccepted } from "../services/plan-downgrade-service";

jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), pool: { connect: jest.fn() } },
}));
jest.mock("../shared/utils", () => ({ log_error: jest.fn(), isLocalServer: () => false }));
// The sign-in strategies are not under test and need real credentials to load.
jest.mock("../passport/passport-strategies/passport-local-login", () => ({ __esModule: true, default: { name: "passport-local-login", authenticate: jest.fn() } }));
jest.mock("../passport/passport-strategies/passport-local-signup", () => ({ __esModule: true, default: { name: "passport-local-signup", authenticate: jest.fn() } }));
jest.mock("../passport/passport-strategies/passport-google", () => ({ __esModule: true, default: { name: "passport-google", authenticate: jest.fn() } }));
jest.mock("../passport/passport-strategies/passport-google-mobile", () => ({ __esModule: true, default: { name: "passport-google-mobile", authenticate: jest.fn() } }));
jest.mock("../passport/passport-strategies/passport-apple-mobile", () => ({ __esModule: true, default: { name: "passport-apple-mobile", authenticate: jest.fn() } }));
jest.mock("../passport/passport-strategies/passport-apple-web", () => ({ __esModule: true, default: { name: "passport-apple-web", authenticate: jest.fn() } }));
jest.mock("../services/plan-downgrade-service", () => ({
  reevaluateDowngradeAfterInvitationAccepted: jest.fn(),
  settlePendingSeatReevaluation: jest.fn(),
}));
jest.mock("../shared/template-create-access", () => ({ enrichSessionWithTemplateCreateAccess: jest.fn() }));

const load = (teamId?: string) =>
  new Promise<any>((resolve, reject) => {
    const user = { id: "00000000-0000-0000-0000-000000000001" };
    const done = (error: unknown, session: unknown) => (error ? reject(error) : resolve(session));
    void (teamId ? deserializeInTeam(user, teamId, done) : deserialize(user, done));
  });

// Web requests restore their session through Passport, which picks the arguments from the arity.
describe("session restore through Passport", () => {
  it("loads the user for a signed-in web request", async () => {
    jest.resetAllMocks();
    (db.query as jest.Mock).mockImplementation(async (sql: string) => ({
      rows: sql.includes("deserialize_user") ? [{ user: { id: "u-1", team_id: "t-1" } }] : [],
    }));
    const passport = new Passport();
    passportConfig(passport);

    const user = await new Promise<any>((resolve, reject) => {
      (passport as any).deserializeUser({ id: "u-1" }, {}, (error: unknown, session: unknown) =>
        error ? reject(error) : resolve(session));
    });

    expect(user.id).toBe("u-1");
    expect(db.pool.connect).not.toHaveBeenCalled();
  });
});

const statements = (mock: jest.Mock) => mock.mock.calls.map(([sql]) => sql as string);

describe("deserialize for another workspace", () => {
  const session = { id: "u-1", team_id: "t-other", email: "member@example.com" };
  const client = { query: jest.fn(), release: jest.fn() };

  beforeEach(() => {
    jest.resetAllMocks();
    (db.query as jest.Mock).mockResolvedValue({ rows: [] });
    (db.pool.connect as jest.Mock).mockResolvedValue(client);
    client.query.mockImplementation(async (sql: string) => ({ rows: sql.includes("deserialize_user") ? [{ user: { ...session } }] : [] }));
  });

  it("never commits the temporary workspace and clears no invitations", async () => {
    const user = await load("t-other");

    expect(user.team_id).toBe("t-other");
    expect(statements(client.query)).toEqual([
      "BEGIN",
      "UPDATE users SET active_team = $2 WHERE id = $1;",
      "SELECT deserialize_user($1) AS user;",
      "ROLLBACK",
    ]);
    expect(client.release).toHaveBeenCalledWith(undefined);
    expect(statements(db.query as jest.Mock).some(sql => sql.includes("email_invitations"))).toBe(false);
  });

  it("rolls back when building the session fails", async () => {
    client.query.mockImplementation(async (sql: string) => {
      if (sql.includes("deserialize_user")) throw new Error("boom");
      return { rows: [] };
    });

    await expect(load("t-other")).rejects.toThrow("boom");
    expect(statements(client.query).pop()).toBe("ROLLBACK");
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it("discards the connection if it cannot roll back", async () => {
    const failure = new Error("connection lost");
    client.query.mockImplementation(async (sql: string) => {
      if (sql === "ROLLBACK") throw failure;
      return { rows: sql.includes("deserialize_user") ? [{ user: { ...session } }] : [] };
    });

    await load("t-other");

    expect(client.release).toHaveBeenCalledWith(failure);
  });
});

// Run only against a disposable database.
const integration = process.env.TEST_MCP_SESSION_DATABASE_URL ? describe : describe.skip;

integration("deserialize for another workspace against PostgreSQL", () => {
  const schema = `mcp_session_${process.pid}`;
  const userId = "00000000-0000-0000-0000-000000000001";
  let pool: Pool;
  let other: Client;

  beforeAll(async () => {
    const connection = { connectionString: process.env.TEST_MCP_SESSION_DATABASE_URL, options: `-c search_path=${schema}` };
    pool = new Pool(connection);
    other = new Client(connection);
    await other.connect();
    await other.query(`
      CREATE SCHEMA ${schema};
      CREATE TABLE users (id UUID PRIMARY KEY, active_team TEXT, email TEXT, password TEXT, last_active TIMESTAMPTZ);
      INSERT INTO users (id, active_team) VALUES ('${userId}', 'home');
      CREATE FUNCTION deserialize_user(_id UUID) RETURNS JSON LANGUAGE SQL
        AS 'SELECT json_build_object(''id'', id, ''team_id'', active_team) FROM users WHERE id = _id';
    `);
  });

  afterAll(async () => {
    await other.query(`DROP SCHEMA ${schema} CASCADE`);
    await other.end();
    await pool.end();
  });

  it("returns a session for that workspace and leaves the user where they were", async () => {
    (db.pool.connect as jest.Mock).mockImplementation(() => pool.connect());
    (db.query as jest.Mock).mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));

    const user = await load("bound");

    expect(user.team_id).toBe("bound");
    const { rows } = await other.query("SELECT active_team FROM users WHERE id = $1", [userId]);
    expect(rows[0].active_team).toBe("home");
  });
});

describe("deserialize consuming a pending invitation", () => {
  const session = { id: "u-1", team_id: "t-1", email: "member@example.com", owner: false, is_admin: false, is_read_only: false };

  const setup = (removed: number, readOnlyAfterReevaluation: boolean) => {
    const order: string[] = [];
    jest.resetAllMocks();
    (reevaluateDowngradeAfterInvitationAccepted as jest.Mock).mockImplementation(async () => { order.push("reevaluated"); });
    (db.query as jest.Mock).mockImplementation(async (sql: string) => {
      if (sql.includes("deserialize_user")) return { rows: [{ user: { ...session } }] };
      if (sql.startsWith("DELETE FROM email_invitations")) { order.push("deleted"); return { rowCount: removed, rows: [] }; }
      if (sql.startsWith("SELECT is_read_only FROM team_members")) {
        order.push("flag-read");
        return { rows: [{ is_read_only: readOnlyAfterReevaluation }] };
      }
      return { rows: [] };
    });
    return order;
  };

  it("re-evaluates and refreshes the read-only state before returning the session", async () => {
    const order = setup(1, true);

    const user = await load();

    expect(order).toEqual(["deleted", "reevaluated", "flag-read"]);
    expect(reevaluateDowngradeAfterInvitationAccepted).toHaveBeenCalledWith("t-1");
    expect(user.is_read_only).toBe(true);
  });

  it("leaves the session alone when there was no invitation to consume", async () => {
    const order = setup(0, true);

    const user = await load();

    expect(order).toEqual(["deleted"]);
    expect(reevaluateDowngradeAfterInvitationAccepted).not.toHaveBeenCalled();
    expect(user.is_read_only).toBe(false);
  });

  it("treats the member as read-only when the flag cannot be refreshed", async () => {
    setup(1, false);
    const query = (db.query as jest.Mock).getMockImplementation()!;
    (db.query as jest.Mock).mockImplementation(async (sql: string) => {
      if (sql.startsWith("SELECT is_read_only FROM team_members")) throw new Error("connection lost");
      return query(sql);
    });

    const user = await load();

    expect(user.is_read_only).toBe(true);
  });
});
