import { createHash } from "crypto";
import db from "../config/db";
import { log_error } from "../shared/utils";
import { ApiError } from "./api-client";
import { IToolOutcome, ToolInputError } from "./tools/types";

interface IStoredIdempotencyPayload {
  __v: 1;
  data: unknown;
  targetIds?: string[];
  __uncertain?: boolean;
  error?: string;
}

const isStoredPayload = (value: unknown): value is IStoredIdempotencyPayload =>
  typeof value === "object" && value !== null && (value as IStoredIdempotencyPayload).__v === 1;

// A claim without a stored response older than this is no longer running.
const STALE_CLAIM_INTERVAL = "2 minutes";
const MAX_UNPERSISTED = 500;

// Results the database refused to store, kept by claim id so same-key retries on this instance can
// still be answered. Other instances (and restarts) fall back to the stale-claim message.
const unpersisted = new Map<string, IStoredIdempotencyPayload>();

const rememberUnpersisted = (id: string, payload: IStoredIdempotencyPayload) => {
  unpersisted.set(id, payload);
  if (unpersisted.size > MAX_UNPERSISTED) unpersisted.delete(unpersisted.keys().next().value as string);
};

const persistResponseWithRetry = async (id: string, payload: IStoredIdempotencyPayload): Promise<void> => {
  const json = JSON.stringify(payload);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await db.query(`UPDATE mcp_idempotency_keys SET response = $2::jsonb WHERE id = $1`, [id, json]);
      unpersisted.delete(id);
      return;
    } catch (error) {
      if (attempt === 2) {
        log_error(error);
        rememberUnpersisted(id, payload);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
};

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
      `SELECT id, request_hash, response, created_at < NOW() - INTERVAL '${STALE_CLAIM_INTERVAL}' AS is_stale
         FROM mcp_idempotency_keys
        WHERE user_id = $1 AND tool = $2 AND idempotency_key = $3`,
      [userId, tool, key]
    );
    const row = existing.rows[0] as
      { id: string; request_hash: string; response: unknown; is_stale?: boolean } | undefined;
    if (!row) {
      throw new ToolInputError("The previous attempt for this idempotency_key did not complete. Please retry.");
    }
    if (row.request_hash !== requestHash) {
      throw new ToolInputError("This idempotency_key was already used with different arguments.");
    }
    if (row.response === null || row.response === undefined) {
      const pending = unpersisted.get(row.id);
      if (pending) {
        await persistResponseWithRetry(row.id, pending);
        row.response = pending;
      } else if (row.is_stale) {
        throw new ToolInputError(
          "The result of the previous attempt with this idempotency_key was not saved, and it may have already succeeded. Verify whether the change occurred or use a new idempotency_key."
        );
      }
    }
    if (row.response === null || row.response === undefined) {
      throw new ToolInputError("A request with this idempotency_key is already in progress. Retry in a moment.");
    }
    if (isStoredPayload(row.response)) {
      if (row.response.__uncertain) {
        throw new ToolInputError(
          "The previous attempt with this idempotency_key timed out or lost connection and may have already succeeded. Verify whether the change occurred or use a new idempotency_key."
        );
      }
      return {
        outcome: {
          data: row.response.data,
          targetIds: Array.isArray(row.response.targetIds) ? row.response.targetIds : undefined,
        },
        replayed: true,
      };
    }
    return { outcome: { data: row.response }, replayed: true };
  }

  try {
    const outcome = await execute();
    await persistResponseWithRetry(claimedId, {
      __v: 1,
      data: outcome.data ?? null,
      targetIds: outcome.targetIds ?? [],
    });
    return { outcome, replayed: false };
  } catch (error) {
    if (error instanceof ApiError && error.mayHaveCommitted) {
      await persistResponseWithRetry(claimedId, {
        __v: 1,
        data: null,
        __uncertain: true,
        error: error.message,
      });
    } else {
      await db.query(`DELETE FROM mcp_idempotency_keys WHERE id = $1`, [claimedId]).catch(log_error);
    }
    throw error;
  }
};
