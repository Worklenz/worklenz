import { randomUUID } from "crypto";
import { Client } from "pg";

// The login strategy runs on the test's own connection, inside its transaction.
let mockClient: Client;
jest.mock("../config/db", () => ({ __esModule: true, default: { query: (sql: string, params?: unknown[]) => mockClient.query(sql, params) } }));
jest.mock("bcrypt", () => ({ __esModule: true, default: { compareSync: (plain: string, hash: string) => plain === hash } }));
jest.mock("../services/audit-log.service", () => ({ logAuditEvent: jest.fn(), resolveOrganizationIdForUserId: jest.fn(async () => null) }));

import localLogin from "../passport/passport-strategies/passport-local-login";
import { USER_SESSIONS_REVOKED_CHANNEL } from "../pg_notify_listeners/db-user-sessions-revoked";
import { createAuthorizationCode } from "../mcp/oauth/service";
import { isLoginRevoked } from "../shared/access-epoch";

// Needs a disposable database with every migration applied. Each test is rolled back.
const url = process.env.ONBOARDING_TEST_DATABASE_URL;
const integration = url ? describe : describe.skip;

integration("onboarding rules in the database", () => {
  const client = new Client({ connectionString: url });
  const one = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows[0];

  const context = { timezone: "UTC", invite_first: "true", lazy_workspace: "false", email_verification: "false", deployment_mode: "self_hosted" };
  const register = async (email: string, extra = {}) =>
    (await one("SELECT register_user($1) AS u", [
      JSON.stringify({ ...context, name: "Person", team_name: `T-${randomUUID()}`, email, password: "hash", ...extra }),
    ])).u as { id: string; team_id: string };
  const registerGoogle = async (email: string, extra = {}) =>
    (await one("SELECT register_google_user($1) AS u", [
      JSON.stringify({ ...context, id: randomUUID(), displayName: "Person", email, ...extra }),
    ])).u as { id: string };

  /** A signed-in browser and a connected app, both opened with the current password. */
  const openAccess = async (user: { id: string; team_id: string }) => {
    await client.query("INSERT INTO pg_sessions (sid, sess, expire) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [
      `s-${user.id}`, JSON.stringify({ passport: { user: { id: user.id } } }),
    ]);
    const app = await one(
      "INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, 'App', ARRAY['https://app.test/cb']) RETURNING id",
      [randomUUID()],
    );
    await client.query(
      `INSERT INTO mcp_connections (client_id, user_id, team_id, organization_id, scopes, access_token_hash,
                                    access_token_expires_at, refresh_token_hash, refresh_token_expires_at)
       SELECT $1, $2, id, organization_id, ARRAY['read'], $4, NOW() + INTERVAL '1 hour', $5, NOW() + INTERVAL '1 day'
       FROM teams WHERE id = $3`,
      [app.id, user.id, user.team_id, randomUUID(), randomUUID()],
    );
  };
  const accessOf = (id: string) =>
    one(
      `SELECT password, (email_verified_at IS NOT NULL) AS verified,
              (SELECT COUNT(*)::INT FROM pg_sessions WHERE sid = 's-' || users.id) AS sessions,
              (SELECT COUNT(*)::INT FROM mcp_connections c WHERE c.user_id = users.id AND c.revoked_at IS NULL) AS apps
       FROM users WHERE id = $1`,
      [id],
    );
  const invite = (teamId: string, email: string) =>
    client.query("SELECT create_team_member($1)", [JSON.stringify({ team_id: teamId, emails: [email], role_name: "Member" })]);

  const login = (email: string) =>
    new Promise<{ id: string; access_epoch: number } | false>((resolve, reject) => {
      const req = { body: {}, session: {}, flash: jest.fn() };
      (localLogin as any)._verify(req, email, "hash", (error: unknown, user: any) => (error ? reject(error) : resolve(user)));
    });

  beforeAll(async () => {
    mockClient = client;
    await client.connect();
    // The session store creates this table at startup, not a migration.
    await client.query("CREATE TABLE IF NOT EXISTS pg_sessions (sid VARCHAR PRIMARY KEY, sess JSON NOT NULL, expire TIMESTAMP(6) NOT NULL)");
  });
  beforeEach(() => client.query("BEGIN"));
  afterEach(() => client.query("ROLLBACK"));
  afterAll(() => client.end());

  describe("an unverified password account", () => {
    it("loses password, sessions and connected apps when a provider proves someone owns the address", async () => {
      const user = await register("a@acme.test", { email_verification: "true" });
      await openAccess(user);
      await client.query("UPDATE users SET google_id = 'g-1' WHERE id = $1", [user.id]);
      expect(await accessOf(user.id)).toEqual({ password: null, verified: true, sessions: 0, apps: 0 });
    });

    it("loses sessions and connected apps, not the new password, after a password reset", async () => {
      const user = await register("a@acme.test", { email_verification: "true" });
      await openAccess(user);
      await client.query("UPDATE users SET password = 'new', email_verified_at = NOW() WHERE id = $1", [user.id]);
      expect(await accessOf(user.id)).toEqual({ password: "new", verified: true, sessions: 0, apps: 0 });
    });

    it("keeps everything when it simply confirms its address", async () => {
      const user = await register("a@acme.test", { email_verification: "true" });
      await openAccess(user);
      await client.query("UPDATE users SET email_verified_at = NOW() WHERE id = $1", [user.id]);
      expect(await accessOf(user.id)).toEqual({ password: "hash", verified: true, sessions: 1, apps: 1 });
    });

    it("keeps everything when it was created with verification off", async () => {
      const user = await register("a@acme.test");
      await openAccess(user);
      await client.query("UPDATE users SET google_id = 'g-1' WHERE id = $1", [user.id]);
      expect(await accessOf(user.id)).toEqual({ password: "hash", verified: false, sessions: 1, apps: 1 });
    });
  });

  describe("password login", () => {
    it("lets someone who left before finishing setup back in", async () => {
      const user = await register("a@acme.test", { lazy_workspace: "true" });
      expect(await login("a@acme.test")).toMatchObject({ id: user.id });
    });

    it("still refuses someone who was deactivated in their only team", async () => {
      const user = await register("a@acme.test");
      await client.query("UPDATE team_members SET active = FALSE WHERE user_id = $1", [user.id]);
      expect(await login("a@acme.test")).toBe(false);
    });

    it.each([
      ["a provider is linked", "google_id = 'g-1'"],
      ["the password is reset", "password = 'new', email_verified_at = NOW()"],
    ])("that was still running when %s does not keep its session", async (_name, change) => {
      const user = await register("a@acme.test", { email_verification: "true" });
      const inFlight = await login("a@acme.test");
      if (!inFlight) throw new Error("login refused");
      expect(await isLoginRevoked(inFlight)).toBe(false);
      await client.query(`UPDATE users SET ${change} WHERE id = $1`, [user.id]);
      expect(await isLoginRevoked(inFlight)).toBe(true);
    });

    it("keeps its session when the address is simply confirmed", async () => {
      const user = await register("a@acme.test", { email_verification: "true" });
      const session = await login("a@acme.test");
      if (!session) throw new Error("login refused");
      await client.query("UPDATE users SET email_verified_at = NOW() WHERE id = $1", [user.id]);
      expect(await isLoginRevoked(session)).toBe(false);
    });
  });

  describe("connecting an app", () => {
    const consent = async (user: { id: string; team_id: string }, accessEpoch: number | undefined, on: Client = client) => {
      const app = await one("INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, 'App', ARRAY['https://app.test/cb']) RETURNING id", [randomUUID()]);
      const { organization_id } = await one("SELECT organization_id FROM teams WHERE id = $1", [user.team_id]);
      mockClient = on;
      return () => createAuthorizationCode({
        client: { id: app.id, clientId: "c", clientName: "App", redirectUris: [] }, userId: user.id, teamId: user.team_id,
        organizationId: organization_id, scopes: ["read"], redirectUri: "https://app.test/cb", codeChallenge: "x", accessEpoch,
      }).finally(() => { mockClient = client; });
    };
    const codes = async (id: string) => (await one("SELECT COUNT(*)::INT AS n FROM mcp_authorization_codes WHERE user_id = $1", [id])).n;

    it.each([0, undefined])("works for a session with epoch %p", async epoch => {
      const user = await register("a@acme.test", { email_verification: "true" });
      expect(await (await consent(user, epoch))()).toMatch(/^wlz_ac_/);
      expect(await codes(user.id)).toBe(1);
    });

    // Commits: two connections have to meet on the same rows.
    it("waits for a reset in progress and is then refused", async () => {
      const user = await register(`${randomUUID()}@acme.test`, { email_verification: "true" });
      const other = new Client({ connectionString: url });
      await other.connect();
      try {
        const approve = await consent(user, 0, other);
        await client.query("COMMIT");
        await client.query("BEGIN");
        await client.query("UPDATE users SET google_id = $2 WHERE id = $1", [user.id, randomUUID()]);
        const { pid } = (await other.query("SELECT pg_backend_pid() AS pid")).rows[0];
        const pending = approve();
        // Ask Postgres itself: a fixed delay would also pass if the insert had simply not started yet.
        const deadline = Date.now() + 3000;
        while (!(await one("SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [pid])).blocked) {
          if (Date.now() > deadline) throw new Error("the authorization never waited for the reset");
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        await client.query("COMMIT");
        expect(await pending).toBeNull();
        expect(await codes(user.id)).toBe(0);
      } finally {
        await client.query("ROLLBACK");
        await other.end();
      }
    });
  });

  // Commits, unlike the other tests: a notification is only delivered on commit.
  it("tells every server to close open sockets exactly when access is revoked", async () => {
    const listener = new Client({ connectionString: url });
    await listener.connect();
    try {
      const heard: (string | undefined)[] = [];
      listener.on("notification", ({ payload }) => heard.push(payload));
      await listener.query(`LISTEN ${USER_SESSIONS_REVOKED_CHANNEL}`);
      const add = (extra = {}) => register(`${randomUUID()}@acme.test`, extra);
      const linked = await add({ email_verification: "true" });
      const reset = await add({ email_verification: "true" });
      const confirmed = await add({ email_verification: "true" });
      const exempt = await add();
      const rolledBack = await add({ email_verification: "true" });
      await client.query("UPDATE users SET google_id = $2 WHERE id = $1", [linked.id, randomUUID()]);
      await client.query("UPDATE users SET password = 'new', email_verified_at = NOW() WHERE id = $1", [reset.id]);
      await client.query("UPDATE users SET email_verified_at = NOW() WHERE id = $1", [confirmed.id]);
      await client.query("UPDATE users SET google_id = $2 WHERE id = $1", [exempt.id, randomUUID()]);
      await client.query("COMMIT");
      await client.query("BEGIN");
      await client.query("UPDATE users SET google_id = $2 WHERE id = $1", [rolledBack.id, randomUUID()]);
      await client.query("ROLLBACK");

      // Sent last, so once it arrives everything before it has too.
      await client.query("SELECT pg_notify($1, 'end')", [USER_SESSIONS_REVOKED_CHANNEL]);
      const deadline = Date.now() + 3000; // below Jest's own limit, so the listener is always closed
      while (!heard.includes("end")) {
        if (Date.now() > deadline) throw new Error("the database notification never arrived");
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(heard).toEqual([linked.id, reset.id, "end"]);
    } finally {
      await listener.end();
    }
  });

  it("treats a changed address as unproven unless the same update verifies it", async () => {
    const user = await registerGoogle("a@acme.test");
    await client.query("UPDATE users SET email = 'b@acme.test' WHERE id = $1", [user.id]);
    expect((await accessOf(user.id)).verified).toBe(false);
    await client.query("UPDATE users SET email = 'c@acme.test', email_verified_at = CURRENT_TIMESTAMP WHERE id = $1", [user.id]);
    expect((await accessOf(user.id)).verified).toBe(true);
  });

  describe("discover_organizations_for_user", () => {
    const discover = async (email: string, verified = true) => {
      const user = await registerGoogle(email);
      if (!verified) await client.query("UPDATE users SET email_verified_at = NULL WHERE id = $1", [user.id]);
      return (await one("SELECT discover_organizations_for_user($1) AS o", [user.id])).o as unknown[];
    };
    beforeEach(async () => {
      const boss = await register("boss@acme.test");
      await client.query(
        `INSERT INTO organization_domains (organization_id, domain, verification_token, status)
         SELECT organization_id, 'acme.test', 'tok', 'VERIFIED' FROM teams WHERE id = $1`,
        [boss.team_id],
      );
    });

    it("offers the workspace to a verified address on the domain", async () => {
      expect(await discover("new@acme.test")).toHaveLength(1);
    });
    it("offers nothing to an unverified address", async () => {
      expect(await discover("new@acme.test", false)).toEqual([]);
    });
    it.each(["new@acme.test.evil.test", "new@sub.acme.test"])("offers nothing to %s", async email => {
      expect(await discover(email)).toEqual([]);
    });
    it("offers nothing when the join policy is off", async () => {
      await client.query("UPDATE organization_domains SET join_policy = 'OFF'");
      expect(await discover("new@acme.test")).toEqual([]);
    });
  });

  describe("invitations sent to a new account's address", () => {
    const pending = async (id: string) =>
      (await client.query("SELECT team_member_id, team_id FROM pending_signup_invitations($1)", [id])).rows as
        { team_member_id: string; team_id: string }[];
    const accept = async (id: string, member: string) =>
      (await one("SELECT accept_signup_invitation($1, $2) AS t", [id, member])).t as string | null;
    const stateOf = (id: string) =>
      one(
        `SELECT active_team, setup_completed, signed_up_via_invitation AS invited,
                (SELECT COUNT(*)::INT FROM team_members WHERE user_id = users.id) AS teams FROM users WHERE id = $1`, [id]);
    let bossA: { id: string; team_id: string };
    let bossB: { id: string; team_id: string };
    beforeEach(async () => {
      bossA = await register("boss-a@acme.test");
      bossB = await register("boss-b@other.test");
      await invite(bossA.team_id, "new@acme.test");
      await invite(bossB.team_id, "new@acme.test");
      await invite(bossB.team_id, "someone@acme.test");
    });

    it("are offered, not accepted, when signing up with Google", async () => {
      const user = await registerGoogle("new@acme.test", { lazy_workspace: "true" });
      expect(await stateOf(user.id)).toEqual({ active_team: null, setup_completed: false, invited: false, teams: 0 });
      expect((await one("SELECT deserialize_user($1) AS s", [user.id])).s.needs_workspace).toBe(true);
      expect((await pending(user.id)).map(p => p.team_id).sort()).toEqual([bossA.team_id, bossB.team_id].sort());
    });

    it("are offered, not accepted, when signing up with Apple", async () => {
      const user = (await one("SELECT register_apple_user($1) AS u", [
        JSON.stringify({ ...context, lazy_workspace: "true", id: randomUUID(), displayName: "Person", email: "new@acme.test" }),
      ])).u as { id: string };
      expect((await stateOf(user.id)).teams).toBe(0);
      expect(await pending(user.id)).toHaveLength(2);
    });

    it("are joined one at a time, leaving the others pending", async () => {
      const user = await registerGoogle("new@acme.test", { lazy_workspace: "true" });
      const choice = (await pending(user.id)).find(p => p.team_id === bossB.team_id)!;
      expect(await accept(user.id, choice.team_member_id)).toBe(bossB.team_id);
      expect(await stateOf(user.id)).toEqual({ active_team: bossB.team_id, setup_completed: true, invited: true, teams: 1 });
      const left = await client.query("SELECT team_id FROM email_invitations WHERE email = 'new@acme.test'");
      expect(left.rows).toEqual([{ team_id: bossA.team_id }]);
      expect((await one("SELECT deserialize_user($1) AS s", [user.id])).s.team_id).toBe(bossB.team_id);
    });

    it("can be joined by someone who also got their own workspace", async () => {
      const user = await registerGoogle("new@acme.test");
      expect((await stateOf(user.id)).teams).toBe(1);
      const [choice] = await pending(user.id);
      expect(await accept(user.id, choice.team_member_id)).toBe(choice.team_id);
      expect((await stateOf(user.id)).active_team).toBe(choice.team_id);
    });

    it("are not offered to an account that has not proved the address", async () => {
      const verified = await registerGoogle("new@acme.test", { lazy_workspace: "true" });
      const [choice] = await pending(verified.id);
      await client.query("UPDATE users SET email_verified_at = NULL WHERE id = $1", [verified.id]);
      expect(await pending(verified.id)).toEqual([]);
      expect(await accept(verified.id, choice.team_member_id)).toBeNull();
      expect((await stateOf(verified.id)).teams).toBe(0);
    });

    it("cannot be accepted by anyone else, or after being withdrawn", async () => {
      const user = await registerGoogle("new@acme.test", { lazy_workspace: "true" });
      const stranger = await registerGoogle("stranger@acme.test", { lazy_workspace: "true" });
      const [first, second] = await pending(user.id);
      expect(await accept(stranger.id, first.team_member_id)).toBeNull();
      await client.query("UPDATE team_members SET active = FALSE WHERE id = $1", [first.team_member_id]);
      await client.query("DELETE FROM email_invitations WHERE team_member_id = $1", [second.team_member_id]);
      expect(await pending(user.id)).toEqual([]);
      expect(await accept(user.id, first.team_member_id)).toBeNull();
      expect(await accept(user.id, second.team_member_id)).toBeNull();
    });

    it("are left to the notifications once setup is finished", async () => {
      const user = await registerGoogle("new@acme.test");
      await client.query("UPDATE users SET setup_completed = TRUE WHERE id = $1", [user.id]);
      expect(await pending(user.id)).toEqual([]);
    });

    it("are still claimed at signup when the person opened the invitation link", async () => {
      const invitation = await one("SELECT team_member_id FROM email_invitations WHERE team_id = $1", [bossA.team_id]);
      const user = await registerGoogle("new@acme.test", { team: bossA.team_id, member_id: invitation.team_member_id });
      expect(await stateOf(user.id)).toEqual({ active_team: bossA.team_id, setup_completed: true, invited: true, teams: 1 });
    });
  });

  it.each(["true", "false"])("verifies a password signup through an invitation link (invite_first %s)", async inviteFirst => {
    const boss = await register("boss@acme.test");
    await invite(boss.team_id, "new@acme.test");
    const invitation = await one("SELECT id, team_member_id FROM email_invitations WHERE team_id = $1", [boss.team_id]);
    const user = await register("new@acme.test", {
      invite_first: inviteFirst, email_verification: "true",
      invited_team_id: boss.team_id, team_member_id: invitation.team_member_id, invitation_id: invitation.id,
    });
    const state = await one(
      `SELECT active_team, setup_completed, signed_up_via_invitation, (email_verified_at IS NOT NULL) AS verified,
              (SELECT COUNT(*)::INT FROM teams WHERE user_id = users.id) AS own_teams FROM users WHERE id = $1`, [user.id]);
    expect(state).toEqual({
      active_team: boss.team_id, setup_completed: true, signed_up_via_invitation: true, verified: true,
      own_teams: inviteFirst === "true" ? 0 : 1,
    });
  });

  it("never falls back to a team the user was deactivated in", async () => {
    const boss = await register("boss@acme.test");
    await invite(boss.team_id, "new@acme.test");
    const { team_member_id } = await one("SELECT team_member_id FROM email_invitations WHERE team_id = $1", [boss.team_id]);
    const user = await registerGoogle("new@acme.test", { team: boss.team_id, member_id: team_member_id });
    await client.query("UPDATE team_members SET active = FALSE WHERE user_id = $1", [user.id]);
    await client.query("SELECT set_active_team($1, NULL)", [user.id]);
    expect((await one("SELECT active_team FROM users WHERE id = $1", [user.id])).active_team).toBeNull();
  });

  it("can be rolled back and applied again", async () => {
    const names = [
      "1796530000000_invite_first_signup", "1796530000002_owner_less_user_safety", "1796540000000_workspace_less_session",
      "1796550000000_email_verification", "1796560000000_organization_domains",
    ];
    const run = async (name: string, direction: "up" | "down") => {
      const statements: string[] = [];
      await require(`../../database/pg-migrations/${name}`)[direction]({ sql: (sql: string) => statements.push(sql) });
      await client.query(statements.join(";\n"));
    };
    await run(names[4], "down");
    await run(names[3], "down");
    // Without the guard nothing marks a Google account verified; its invitation link must still work.
    const boss = await register("boss@acme.test");
    await invite(boss.team_id, "new@acme.test");
    const { team_member_id } = await one("SELECT team_member_id FROM email_invitations WHERE team_id = $1", [boss.team_id]);
    const user = await registerGoogle("new@acme.test", { team: boss.team_id, member_id: team_member_id });
    expect((await one("SELECT active_team FROM users WHERE id = $1", [user.id])).active_team).toBe(boss.team_id);

    // Approved while away: a member with no active team yet, who must still be able to sign in.
    const away = await register("away@acme.test", { lazy_workspace: "true" });
    await client.query("INSERT INTO team_members (user_id, team_id, role_id) SELECT $1, id, (SELECT id FROM roles WHERE team_id = teams.id AND default_role) FROM teams WHERE id = $2", [away.id, boss.team_id]);
    for (const name of names.slice(0, 3).reverse()) await run(name, "down");
    expect((await one("SELECT deserialize_user($1) AS s", [away.id])).s?.team_id).toBe(boss.team_id);
    for (const name of names) await run(name, "up");
    expect((await register("again@acme.test")).team_id).toBeTruthy();
  });
});
