import db from "../config/db";
import { log_error } from "../shared/utils";
import { IMcpAuth, McpScope } from "./types";

export type ToolCallResult = "success" | "error" | "denied" | "rate_limited";

export interface IToolCallRecord {
  auth: IMcpAuth;
  tool: string;
  scope: McpScope;
  result: ToolCallResult;
  errorCode?: string;
  targetIds?: string[];
  durationMs?: number;
}

// Records who called what, never the request or response content. A failed write must not fail the call,
// so it resolves false instead: the call is then missing from the rate-limit counts.
export const recordToolCall = async (record: IToolCallRecord): Promise<boolean> => {
  try {
    await db.query(
      `INSERT INTO mcp_tool_calls
         (connection_id, organization_id, team_id, user_id, client_name, tool, scope, result, error_code, target_ids, duration_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        record.auth.connectionId, record.auth.organizationId, record.auth.teamId, record.auth.userId,
        record.auth.clientName, record.tool, record.scope, record.result, record.errorCode ?? null,
        (record.targetIds ?? []).slice(0, 50), record.durationMs ?? null,
      ]
    );
    return true;
  } catch (error) {
    log_error(error);
    return false;
  }
};
