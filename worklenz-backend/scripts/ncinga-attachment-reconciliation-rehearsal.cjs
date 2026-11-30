'use strict';

// Local rehearsal only. Verify both copies of every file before updating a
// database pointer; this script never writes to Azure or to the application DB.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');
const { Client } = require('pg');

const root = '/tmp/ncinga_recovery_blob_rehearsal';
const teamId = '4253ecd8-7eb1-42a3-b067-2d10a69c847d';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const extension = /^[a-zA-Z0-9_-]{1,32}$/;
const env = dotenv.parse(fs.readFileSync(path.resolve(__dirname, '../.env')));
const database = process.env.NCINGA_REHEARSAL_DATABASE || 'ncinga_recovery_rehearsal';
if (!['ncinga_recovery_rehearsal', 'ncinga_recovery_rehearsal_verify'].includes(database)) {
  throw new Error('Invalid rehearsal destination');
}
const db = new Client({ host: '127.0.0.1', port: 5432, user: env.DB_USER,
  password: env.DB_PASSWORD, database });

async function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  if (!Array.isArray(manifest) || manifest.length !== 28 || new Set(manifest.map(row => row.id)).size !== 28) {
    throw new Error('Unexpected attachment manifest');
  }
  for (const row of manifest) {
    if (![row.id, row.project_id, row.old_team_id, row.new_team_id].every(value => uuid.test(value)) ||
        row.new_team_id !== teamId || !extension.test(row.type) || !/^[0-9a-f]{64}$/.test(row.sha256)) {
      throw new Error('Invalid attachment manifest entry');
    }
    for (const team of [row.old_team_id, row.new_team_id]) {
      const file = path.join(root, 'secure', team, row.project_id, `${row.id}.${row.type}`);
      const bytes = fs.readFileSync(file);
      if (bytes.length !== row.size || crypto.createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
        throw new Error(`Local copy verification failed for ${row.id}`);
      }
    }
  }

  await db.connect();
  await db.query('BEGIN');
  const { rows: [destination] } = await db.query('SELECT current_database() AS db, inet_server_addr()::text AS host');
  if (destination.db !== database || destination.host !== '127.0.0.1/32') {
    throw new Error('Unexpected destination database');
  }
  const { rows } = await db.query(`SELECT a.id,a.project_id,a.team_id,a.type,p.team_id AS target_team
    FROM task_attachments a JOIN projects p ON p.id=a.project_id
    WHERE p.team_id=$1 AND a.team_id<>p.team_id FOR UPDATE OF a`, [teamId]);
  const manifestById = new Map(manifest.map(row => [row.id, row]));
  if (rows.length !== manifest.length || rows.some(row => {
    const item = manifestById.get(row.id);
    return !item || row.team_id !== item.old_team_id || row.project_id !== item.project_id ||
      row.type !== item.type || row.target_team !== item.new_team_id;
  })) throw new Error('Database attachments differ from the verified manifest');

  await db.query(`INSERT INTO recovery_stage.cross_team_originals
    SELECT 'task_attachments', a.id::text, to_jsonb(a) FROM task_attachments a
    WHERE a.id=ANY($1::uuid[])`, [manifest.map(row => row.id)]);
  const updated = await db.query(`UPDATE task_attachments SET team_id=$1
    WHERE id=ANY($2::uuid[])`, [teamId, manifest.map(row => row.id)]);
  if (updated.rowCount !== manifest.length) throw new Error('Attachment update count changed');
  await db.query('COMMIT');
  console.log(`Verified and relinked ${updated.rowCount} attachments in the local rehearsal.`);
}

main().catch(async error => {
  console.error(error.message);
  try { await db.query('ROLLBACK'); } catch { /* no open transaction */ }
  process.exitCode = 1;
}).finally(async () => { try { await db.end(); } catch { /* no connection */ } });
