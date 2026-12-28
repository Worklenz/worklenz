import { randomUUID } from "crypto";
import { Client } from "pg";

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

  beforeAll(async () => {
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

  it("lets a Google signup claim the invitations sent to its address only", async () => {
    const boss = await register("boss@acme.test");
    await invite(boss.team_id, "new@acme.test");
    await invite(boss.team_id, "other@acme.test");
    const user = await registerGoogle("new@acme.test");
    expect((await one("SELECT COUNT(*)::INT AS n FROM team_members WHERE user_id = $1", [user.id])).n).toBe(1);
    expect((await one("SELECT COUNT(*)::INT AS n FROM email_invitations WHERE team_id = $1", [boss.team_id])).n).toBe(1);
    expect((await one("SELECT signed_up_via_invitation AS v FROM users WHERE id = $1", [user.id])).v).toBe(true);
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
    const user = await registerGoogle("new@acme.test");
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
    // Without the guard nothing marks a Google account verified; its invitations must still be claimable.
    const boss = await register("boss@acme.test");
    await invite(boss.team_id, "new@acme.test");
    const user = await registerGoogle("new@acme.test");
    expect((await one("SELECT active_team FROM users WHERE id = $1", [user.id])).active_team).toBe(boss.team_id);

    for (const name of names.slice(0, 3).reverse()) await run(name, "down");
    for (const name of names) await run(name, "up");
    expect((await register("again@acme.test")).team_id).toBeTruthy();
  });
});
