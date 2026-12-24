import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { getOrgActiveNonGuestMembers } from '../services/plan-downgrade-service';

// Must point to a disposable database. Application DB_* credentials are never used.
const integration = process.env.TEST_SECURITY_DATABASE_URL ? describe : describe.skip;

integration('seat count against database rows', () => {
  const schema = `seat_count_test_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  const ownerId = randomUUID();
  const teamId = randomUUID();

  const addUser = async (email: string) => {
    const id = randomUUID();
    await pool.query('INSERT INTO users(id, email, name) VALUES ($1, $2, $2)', [id, email]);
    return id;
  };
  const addMember = async (userId: string | null, roleId: string | null = null) => {
    const id = randomUUID();
    await pool.query('INSERT INTO team_members(id, user_id, team_id, role_id) VALUES ($1, $2, $3, $4)', [
      id, userId, teamId, roleId,
    ]);
    return id;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: process.env.TEST_SECURITY_DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({
      connectionString: process.env.TEST_SECURITY_DATABASE_URL,
      options: `-c search_path=${schema},public`,
    });
    await pool.query(`
      CREATE TABLE users(id UUID PRIMARY KEY, email TEXT, name TEXT, avatar_url TEXT);
      CREATE TABLE teams(id UUID PRIMARY KEY, user_id UUID);
      CREATE TABLE roles(id UUID PRIMARY KEY, owner BOOLEAN DEFAULT FALSE, admin_role BOOLEAN DEFAULT FALSE);
      CREATE TABLE team_members(
        id UUID PRIMARY KEY, user_id UUID, team_id UUID, role_id UUID,
        active BOOLEAN DEFAULT TRUE, is_read_only BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE email_invitations(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), team_id UUID, team_member_id UUID, email TEXT, name TEXT);
      CREATE TABLE project_access_levels(id UUID PRIMARY KEY, key TEXT);
      CREATE TABLE project_members(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), team_member_id UUID, project_access_level_id UUID);
      CREATE VIEW team_member_info_view AS
        SELECT u.avatar_url,
               COALESCE(u.email, (SELECT ei.email FROM email_invitations ei WHERE ei.team_member_id = tm.id)) AS email,
               COALESCE(u.name, (SELECT ei.name FROM email_invitations ei WHERE ei.team_member_id = tm.id)) AS name,
               u.id AS user_id, tm.id AS team_member_id, tm.team_id, tm.active
        FROM team_members tm LEFT JOIN users u ON tm.user_id = u.id;
    `);
    await pool.query('INSERT INTO teams(id, user_id) VALUES ($1, $2)', [teamId, ownerId]);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it('records a re-evaluation request only when an accepted invitation is consumed', async () => {
    await pool.query('CREATE TABLE IF NOT EXISTS seat_reevaluation_requests(owner_id UUID PRIMARY KEY, requested_at TIMESTAMPTZ NOT NULL DEFAULT CLOCK_TIMESTAMP())');
    let sql = '';
    await require('../../database/pg-migrations/1796700000000_seat_reevaluation_requests').up({ sql: (s: string) => { sql = s; } });
    await pool.query(sql);
    const invite = async (userId: string | null) => {
      const member = await addMember(userId);
      await pool.query('INSERT INTO email_invitations(team_id, team_member_id) VALUES ($1, $2)', [teamId, member]);
      await pool.query('DELETE FROM email_invitations WHERE team_member_id = $1', [member]);
      return member;
    };
    const requests = async () => (await pool.query('SELECT owner_id FROM seat_reevaluation_requests')).rows;
    const members = [await invite(null)];
    expect(await requests()).toEqual([]);

    members.push(await invite(await addUser('joined@example.com')));
    expect(await requests()).toEqual([{ owner_id: ownerId }]);

    await pool.query('DELETE FROM team_members WHERE id = ANY($1::uuid[])', [members]);
  });

  it('counts accepted members and excludes pending invitees, members without an account and inactive members', async () => {
    const accepted = await addUser('accepted@example.com');
    await addMember(accepted);

    // Invitee without an account: user_id is NULL, the email comes from the invitation.
    const pendingNoAccount = await addMember(null);
    await pool.query('INSERT INTO email_invitations(team_id, team_member_id, email, name) VALUES ($1, $2, $3, $3)', [
      teamId, pendingNoAccount, 'pending-new@example.com',
    ]);

    // Invitee who already has an account but has not accepted yet.
    const pendingExisting = await addUser('pending-existing@example.com');
    const pendingExistingMember = await addMember(pendingExisting);
    await pool.query('INSERT INTO email_invitations(team_id, team_member_id, email, name) VALUES ($1, $2, $3, $3)', [
      teamId, pendingExistingMember, 'pending-existing@example.com',
    ]);

    // Member row without an account and without an invitation.
    await addMember(null);

    // Deactivated member.
    const inactive = await addUser('inactive@example.com');
    const inactiveMember = await addMember(inactive);
    await pool.query('UPDATE team_members SET active = FALSE WHERE id = $1', [inactiveMember]);

    const members = await getOrgActiveNonGuestMembers(pool, ownerId);
    expect(members.map(m => m.email)).toEqual(['accepted@example.com']);

    // Once the invitation is accepted (row deleted), the member counts.
    await pool.query('DELETE FROM email_invitations WHERE team_member_id = $1', [pendingExistingMember]);
    const after = await getOrgActiveNonGuestMembers(pool, ownerId);
    expect(after.map(m => m.email).sort()).toEqual(['accepted@example.com', 'pending-existing@example.com']);
  });
});
