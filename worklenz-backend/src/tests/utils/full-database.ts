import { execFileSync } from "child_process";
import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { Pool } from "pg";

/**
 * A throwaway database with the real schema: the base SQL files, then every migration. For suites
 * that run report queries, which touch too many tables and views to declare by hand.
 *
 * Needs TEST_SECURITY_DATABASE_URL, pointing at a disposable server whose user may CREATE DATABASE.
 * Application DB_* credentials are never used.
 */
const BACKEND_ROOT = path.join(__dirname, "../../..");
const BASE_SQL = ["0_extensions", "1_tables", "indexes", "4_functions", "triggers", "3_views", "2_dml"];

export interface FullDatabase {
  pool: Pool;
  drop(): Promise<void>;
}

export async function createFullDatabase(prefix: string): Promise<FullDatabase> {
  const url = new URL(process.env.TEST_SECURITY_DATABASE_URL as string);
  const name = `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const server = new Pool({ connectionString: url.toString() });
  await server.query(`CREATE DATABASE ${name}`);

  const target = new URL(url.toString());
  target.pathname = `/${name}`;
  const pool = new Pool({ connectionString: target.toString(), max: 10 });
  for (const file of BASE_SQL) {
    await pool.query(fs.readFileSync(path.join(BACKEND_ROOT, "database/sql", `${file}.sql`), "utf8"));
  }

  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const port = url.port || "5432";
  // Both sets are given, so a developer's .env (MIGRATION_DB_*) can never point this elsewhere.
  execFileSync(process.execPath, [path.join(BACKEND_ROOT, "scripts/migrate.js"), "up"], {
    cwd: BACKEND_ROOT,
    stdio: "pipe",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      DB_USER: user, DB_PASSWORD: password, DB_HOST: url.hostname, DB_PORT: port, DB_NAME: name,
      MIGRATION_DB_USER: user, MIGRATION_DB_PASSWORD: password, MIGRATION_DB_HOST: url.hostname,
      MIGRATION_DB_PORT: port, MIGRATION_DB_NAME: name,
    },
  });

  return {
    pool,
    async drop() {
      await pool.end();
      await server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await server.end();
    },
  };
}
