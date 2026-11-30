'use strict';

// Read backup #4 and stage incident records only into a disposable local clone.
// This script refuses to connect its destination to an application database.
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const root = path.resolve(__dirname, '..');
const backup = dotenv.parse(fs.readFileSync(path.join(root, '.env.selfhosted')));
const local = dotenv.parse(fs.readFileSync(path.join(root, '.env')));
const destinationDatabase = process.env.NCINGA_REHEARSAL_DATABASE || 'ncinga_recovery_rehearsal';
if (!['ncinga_recovery_rehearsal', 'ncinga_recovery_rehearsal_verify'].includes(destinationDatabase)) {
  throw new Error('Invalid rehearsal destination');
}
const source = new Client({
  host: backup.DB_HOST, port: Number(backup.DB_PORT), user: backup.DB_USER,
  password: backup.DB_PASSWORD, database: 'worklenz_ncinga_db',
  options: '-c default_transaction_read_only=on -c timezone=UTC',
});
const destination = new Client({
  host: '127.0.0.1', port: 5432, user: local.DB_USER, password: local.DB_PASSWORD,
  database: destinationDatabase, options: '-c timezone=UTC',
});
const identifier = value => `"${value.replace(/"/g, '""')}"`;
const teamNames = ['QA', 'SW Development-archived', 'SoC Srvice-archived',
  'DC Practice', 'Networking & Telecom Services-archived'];
const deletedTeamNames = [...teamNames, 'BA', 'Cloud & AI Services-archived',
  'Cyber Security Service-archived', 'Logistics', 'VP Delivery Excellence'];

async function main() {
  await Promise.all([source.connect(), destination.connect()]);
  await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await destination.query('BEGIN');
  const { rows: [{ db, host }] } = await destination.query(
    'SELECT current_database() AS db, inet_server_addr()::text AS host'
  );
  if (db !== destinationDatabase || host !== '127.0.0.1/32') {
    throw new Error(`Unexpected destination: ${db} at ${host}`);
  }
  await destination.query('CREATE SCHEMA recovery_stage');
  const { rows: statusRows } = await source.query(`
    SELECT s.id FROM task_statuses s
    JOIN teams tm ON tm.id = s.team_id
    JOIN projects p ON p.id = s.project_id
    WHERE tm.name = ANY($1::text[]) AND s.team_id <> p.team_id
      AND p.team_id = '4253ecd8-7eb1-42a3-b067-2d10a69c847d'::uuid
  `, [teamNames]);
  const statusIds = statusRows.map(row => row.id);
  const { rows: taskRows } = await source.query(
    'SELECT id FROM tasks WHERE status_id = ANY($1::uuid[])', [statusIds]
  );
  const taskIds = taskRows.map(row => row.id);
  if (statusIds.length !== 44 || taskIds.length !== 2059) {
    throw new Error(`Unexpected backup scope: ${statusIds.length} statuses, ${taskIds.length} tasks`);
  }

  const staged = new Set();
  async function stage(table, query, parameters) {
    const records = (await source.query(query, parameters)).rows.map(row => row.raw);
    if (!records.length) return;
    if (staged.has(table)) throw new Error(`Duplicate staging target ${table}`);
    const name = identifier(table);
    const columns = `SELECT column_name, udt_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`;
    const [sourceColumns, destinationColumns] = await Promise.all([
      source.query(columns, [table]), destination.query(columns, [table]),
    ]);
    if (JSON.stringify(sourceColumns.rows) !== JSON.stringify(destinationColumns.rows)) {
      throw new Error(`Schema mismatch in ${table}`);
    }
    await destination.query(`CREATE TABLE recovery_stage.${name} (LIKE public.${name})`);
    for (let offset = 0; offset < records.length; offset += 500) {
      const json = `[${records.slice(offset, offset + 500).join(',')}]`;
      await destination.query(`INSERT INTO recovery_stage.${name}
        SELECT * FROM json_populate_recordset(NULL::recovery_stage.${name}, $1::json)`, [json]);
    }
    staged.add(table);
    console.log(`${table}: ${records.length}`);
  }

  await stage('task_statuses', 'SELECT row_to_json(x)::text raw FROM task_statuses x WHERE id=ANY($1::uuid[])', [statusIds]);
  await stage('tasks', 'SELECT row_to_json(x)::text raw FROM tasks x WHERE id=ANY($1::uuid[])', [taskIds]);
  const { rows: childRelations } = await source.query(`
    SELECT c.conrelid::regclass::text AS table_name, a.attname AS column_name
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    WHERE c.contype='f' AND c.confrelid='tasks'::regclass
      AND array_length(c.conkey,1)=1 AND c.conrelid <> 'tasks'::regclass
  `);
  const childColumns = new Map();
  for (const relation of childRelations) {
    const columns = childColumns.get(relation.table_name) || [];
    columns.push(relation.column_name);
    childColumns.set(relation.table_name, columns);
  }
  for (const [table, columns] of childColumns) {
    // Historical notifications should not be replayed in the recovered app.
    if (table === 'user_notifications') continue;
    const where = columns.map(column => `${identifier(column)}=ANY($1::uuid[])`).join(' OR ');
    await stage(table, `SELECT row_to_json(x)::text raw FROM ${identifier(table)} x WHERE ${where}`, [taskIds]);
  }
  await stage('team_labels', `SELECT row_to_json(x)::text raw FROM team_labels x WHERE id IN
    (SELECT label_id FROM task_labels WHERE task_id=ANY($1::uuid[]))`, [taskIds]);
  await stage('team_members', `SELECT row_to_json(x)::text raw FROM team_members x WHERE id IN
    (SELECT team_member_id FROM tasks_assignees WHERE task_id=ANY($1::uuid[])
     UNION SELECT pm.team_member_id FROM project_members pm JOIN team_members tm ON tm.id=pm.team_member_id
       JOIN teams old_team ON old_team.id=tm.team_id JOIN projects p ON p.id=pm.project_id
       WHERE old_team.name=ANY($2::text[]) AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d')`, [taskIds, deletedTeamNames]);
  await stage('cfd_daily_snapshots', `SELECT row_to_json(x)::text raw FROM cfd_daily_snapshots x
    WHERE status_id=ANY($1::uuid[])`, [statusIds]);
  await stage('project_logs', `SELECT row_to_json(x)::text raw FROM project_logs x
    JOIN teams old_team ON old_team.id=x.team_id JOIN projects p ON p.id=x.project_id
    WHERE old_team.name=ANY($1::text[]) AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d'`, [deletedTeamNames]);
  await stage('project_members', `SELECT row_to_json(x)::text raw FROM project_members x
    JOIN team_members tm ON tm.id=x.team_member_id JOIN teams old_team ON old_team.id=tm.team_id
    JOIN projects p ON p.id=x.project_id WHERE old_team.name=ANY($1::text[])
      AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d'`, [deletedTeamNames]);
  await stage('project_invitation_links', `SELECT row_to_json(x)::text raw FROM project_invitation_links x
    JOIN teams old_team ON old_team.id=x.team_id JOIN projects p ON p.id=x.project_id
    WHERE old_team.name=ANY($1::text[]) AND p.team_id='4253ecd8-7eb1-42a3-b067-2d10a69c847d'`, [deletedTeamNames]);
  for (const table of ['task_comment_contents', 'task_comment_attachments', 'task_comment_mentions', 'task_comment_reactions']) {
    await stage(table, `SELECT row_to_json(x)::text raw FROM ${identifier(table)} x WHERE comment_id IN
      (SELECT id FROM task_comments WHERE task_id=ANY($1::uuid[]))`, [taskIds]);
  }
  await destination.query('COMMIT');
  await source.query('ROLLBACK');
  console.log(`Staged in ${destinationDatabase}; no production data changed.`);
}

main().catch(async error => {
  console.error(error.message);
  await Promise.allSettled([destination.query('ROLLBACK'), source.query('ROLLBACK')]);
  process.exitCode = 1;
}).finally(async () => {
  await Promise.allSettled([source.end(), destination.end()]);
});
