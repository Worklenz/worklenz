import type { PoolClient } from "pg";
import db from "../config/db";
import { log_error } from "./utils";

/** Runs `work` in a transaction on its own connection: COMMIT when it returns, ROLLBACK when it throws. */
export async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const value = await work(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      log_error(rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}
