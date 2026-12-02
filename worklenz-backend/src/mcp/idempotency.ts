import { createHash } from "crypto";
import db from "../config/db";
import { log_error } from "../shared/utils";
import { IToolOutcome, ToolInputError } from "./tools/types";

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonicalize((value as Record<string, unknown>)[k])])
    );
  }
  return value;
};

export const hashIdempotencyArgs = (args: Record<string, unknown>): string =>
  createHash("sha256").update(JSON.stringify(canonicalize(args))).digest("hex");

export interface IIdempotencyResult {
  outcome: IToolOutcome;
  replayed: boolean;
}

/**
 * Deduplicates write tool calls by (user_id, tool, idempotency_key) using mcp_idempotency_keys.
 * Failed executions release their claimed key so transient errors can be retried safely.
 */
export const runWithIdempotency = async (
  userId: string,
  tool: string,
  idempotencyKey: string,
  argsWithoutKey: Record<string, unknown>,
  execute: () => Promise<IToolOutcome>
): Promise<IIdempotencyResult> => {
  const key = idempotencyKey.trim();
  const requestHash = hashIdempotencyArgs(argsWithoutKey);

  // Best-effort cleanup of keys older than 24 hours.
  void db.query(`DELETE FROM mcp_idempotency_keys WHERE created_at < NOW() - INTERVAL '1 day'`).catch(log_error);

  const inserted = await db.query(
    `INSERT INTO mcp_idempotency_keys (user_id, tool, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, tool, idempotency_key) DO NOTHING
     RETURNING id`,
    [userId, tool, key, requestHash]
  );

  const claimedId = (inserted.rows[0] as { id?: string } | undefined)?.id;
  if (!claimedId) {
    const existing = await db.query(
      `SELECT request_hash, response
         FROM mcp_idempotency_keys
        WHERE user_id = $1 AND tool = $2 AND idempotency_key = $3`,
      [userId, tool, key]
    );
    const row = existing.rows[0] as { request_hash: string; response: unknown } | undefined;
    if (!row) {
      throw new ToolInputError("The previous attempt for this idempotency_key did not complete. Please retry.");
    }
    if (row.request_hash !== requestHash) {
      throw new ToolInputError("This idempotency_key was already used with different arguments.");
    }
    if (row.response === null || row.response === undefined) {
      throw new ToolInputError("A request with this idempotency_key is already in progress. Retry in a moment.");
    }
    return { outcome: { data: row.response }, replayed: true };
  }

  try {
    const outcome = await execute();
    await db.query(
      `UPDATE mcp_idempotency_keys SET response = $2::jsonb WHERE id = $1`,
      [claimedId, JSON.stringify(outcome.data ?? null)]
    ).catch(log_error);
    return { outcome, replayed: false };
  } catch (error) {
    await db.query(`DELETE FROM mcp_idempotency_keys WHERE id = $1`, [claimedId]).catch(log_error);
    throw error;
  }
};
